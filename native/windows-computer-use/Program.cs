using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;
using Json = System.Collections.Generic.Dictionary<string, object>;

namespace CodexDeck.ComputerUse
{
    internal static class Arguments
    {
        internal static string Text(this Json args, string name, string fallback = null)
        {
            object value;
            if (!args.TryGetValue(name, out value) && fallback != null) return fallback;
            if (!(value is string)) throw new ArgumentException("Expected string for " + name);
            return (string)value;
        }

        internal static int Number(this Json args, string name, int min, int max, int? fallback = null)
        {
            object value;
            if (!args.TryGetValue(name, out value) && fallback.HasValue) return fallback.Value;
            if (!(value is int) || (int)value < min || (int)value > max) throw new ArgumentException("Invalid " + name);
            return (int)value;
        }

        internal static bool Flag(this Json args, string name)
        {
            object value;
            return args.TryGetValue(name, out value) && true.Equals(value);
        }
    }

    // Private pipes and grants per MCP connection. Ownership spans all homes.
    internal sealed partial class Desktop
    {
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(int flags, bool inherit, int access);
        [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Codex Deck", "Computer Use");
        static readonly string Disabled = Path.Combine(Folder, "disabled");
        static readonly JavaScriptSerializer Codec = new JavaScriptSerializer { MaxJsonLength = 24 * 1024 * 1024 };
        static bool Interactive()
        {
            IntPtr desktop = OpenInputDesktop(0, false, 0x100);
            if (desktop == IntPtr.Zero) return false;
            CloseDesktop(desktop);
            return Environment.UserInteractive;
        }

        static void Reply(object response)
        {
            Console.WriteLine(Codec.Serialize(response));
            Console.Out.Flush();
        }

        [STAThread]
        static int Main(string[] argv)
        {
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)));
            try
            {
                SetProcessDpiAwarenessContext(new IntPtr(-4)); // Per-monitor V2, physical pixels
                string mode = argv.Length >= 1 ? argv[0] : "";
                if (mode == "serve")
                {
                    Application.EnableVisualStyles();
                    new Desktop().Serve();
                    return 0;
                }
                if (mode == "permissions") { Reply(SavedPermissions()); return 0; }
                if (mode == "revoke" && argv.Length == 2) { Reply(RevokePermission(argv[1])); return 0; }
                if (mode == "disable" || mode == "enable")
                {
                    Directory.CreateDirectory(Folder);
                    if (mode == "disable") File.WriteAllText(Disabled, "off");
                    else File.Delete(Disabled);
                }
                else if (mode != "status" && mode != "check") throw new ArgumentException("Unknown helper command.");
                bool available = Interactive(), enabled = !File.Exists(Disabled);
                if (mode == "check")
                {
                    bool uia = available && AutomationElement.RootElement.Current.ControlType != null;
                    bool ok = uia && enabled;
                    Reply(new { ok, message = ok ? "Ready. New app access requires approval on Windows unless you remembered permission." : "Unlock the Windows desktop and enable Computer apps.",
                        items = new[] { new { id = "desktop", label = "Interactive desktop", ok = available },
                            new { id = "automation", label = "Windows UI Automation", ok = uia },
                            new { id = "enabled", label = "Computer apps", ok = enabled },
                            new { id = "capture", label = "Windows Graphics Capture", ok = Capture.Supported } } });
                }
                else Reply(new { running = true, interactive = available, enabled, graphicsCapture = Capture.Supported, appPermissions = SavedPermissions() });
                return 0;
            }
            catch (Exception e) { Reply(new { error = new { message = e.Message } }); return 1; }
        }

        readonly BlockingCollection<string> requests = new BlockingCollection<string>(4);
        readonly Mutex owner = new Mutex(false, @"Local\CodexDeck.ComputerUse.Desktop");
        readonly StopBar bar = new StopBar();
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 500 };
        volatile bool active, stopping;
        string description;
        volatile App[] approvedApps = new App[0];
        long permissionCheckAt;
        readonly HashSet<string> verified = new HashSet<string>();

        void OnSta(Action action)
        {
            var completion = new TaskCompletionSource<bool>();
            var thread = new Thread(delegate() {
                try { action(); completion.SetResult(true); }
                catch (Exception e) { completion.SetException(e); }
            }) { IsBackground = true };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            // Shell catalog access must not block the Stop bar's message pump.
            while (!completion.Task.IsCompleted) { Check(); Thread.Sleep(25); }
            completion.Task.GetAwaiter().GetResult();
        }

        void Serve()
        {
            // EOF, Esc and Stop also work during a blocked PrintWindow or UIA call.
            activity = new DesktopActivity();
            timer.Tick += delegate {
                if (active)
                {
                    try { Check(); }
                    catch (Exception) { Stop(); }
                }
                if ((active && (!Interactive() || GetAsyncKeyState(27) < 0)) || File.Exists(Disabled)) Stop();
            };
            timer.Start();
            bar.Cancel.Click += delegate { Stop(); };
            var handle = bar.Handle;
            new Thread(ProcessRequests) { IsBackground = true }.Start();
            new Thread(delegate() {
                using (var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
                {
                    string line;
                    while ((line = reader.ReadLine()) != null) requests.Add(line);
                }
                Stop();
            }) { IsBackground = true }.Start();
            Application.Run();
        }

        void Stop()
        {
            stopping = true;
            ReleaseInputs();
            Environment.Exit(2);
        }

        void Check()
        {
            if (!active || stopping || File.Exists(Disabled) || !Interactive()) throw new InvalidOperationException("Computer use stopped. Ask the user before continuing.");
            long now = DesktopActivity.GetTickCount64();
            if (now - Interlocked.Read(ref permissionCheckAt) >= 100)
            {
                foreach (var app in approvedApps) ValidateGrant(app);
                Interlocked.Exchange(ref permissionCheckAt, now);
            }
        }

        void ProcessRequests()
        {
            foreach (var line in requests.GetConsumingEnumerable())
            {
                try
                {
                    var request = Codec.Deserialize<Json>(line);
                    string method = request.Text("method");
                    if (method == "begin")
                    {
                        if (active) throw new InvalidOperationException("A program is already running.");
                        if (!Interactive() || File.Exists(Disabled)) throw new InvalidOperationException("Unlock Windows and enable Computer apps in Deck.");
                        try { if (!owner.WaitOne(0)) throw new InvalidOperationException("Another Codex program is using this desktop."); }
                        catch (AbandonedMutexException) { }
                        verified.Clear();
                        active = true;
                        description = request.Text("description");
                        bar.Invoke((Action)delegate { timer.Interval = 30; bar.ShowTask(description); });
                        Reply(new { result = true });
                    }
                    else if (method == "end" && active)
                    {
                        ReleaseInputs();
                        bar.Invoke((Action)delegate { bar.Hide(); timer.Interval = 500; });
                        active = false;
                        owner.ReleaseMutex();
                        Reply(new { result = true });
                    }
                    else
                    {
                        Check();
                        var result = Dispatch(method, (Json)request["params"]);
                        Check();
                        Reply(new { result });
                    }
                }
                catch (Exception e) { Reply(new { error = e.Message }); }
            }
        }

        sealed class StopBar : Form
        {
            internal readonly Button Cancel = new Button { Text = "Stop (Esc)", Dock = DockStyle.Right, Width = 106, UseMnemonic = false };
            readonly Label task = new Label { AutoEllipsis = true, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, UseMnemonic = false };
            protected override bool ShowWithoutActivation { get { return true; } }
            internal StopBar()
            {
                Text = "Codex Deck Computer Use";
                TopMost = true;
                ShowInTaskbar = false;
                FormBorderStyle = FormBorderStyle.None;
                StartPosition = FormStartPosition.Manual;
                Font = SystemFonts.MessageBoxFont;
                Padding = new Padding(6);
                Controls.Add(task);
                Controls.Add(Cancel);
            }
            internal void ShowTask(string description)
            {
                task.Text = "Codex   " + description;
                var area = Screen.PrimaryScreen.WorkingArea;
                float scale = DeviceDpi / 96f;
                int width = Math.Min(area.Width - 20, (int)(380 * scale)), height = (int)(48 * scale);
                Cancel.Width = (int)(94 * scale);
                Bounds = new Rectangle(area.Right - width - 10, area.Bottom - height - 10, width, height);
                Show();
            }
        }
    }
}
