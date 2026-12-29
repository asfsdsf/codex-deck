using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Json = System.Collections.Generic.Dictionary<string, object>;

namespace CodexDeck.ComputerUse
{
    internal sealed partial class Desktop
    {
        delegate bool Enumerate(IntPtr hwnd, IntPtr data);
        [DllImport("user32.dll")] static extern bool EnumWindows(Enumerate callback, IntPtr data);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder name, int size);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmWindowBounds(IntPtr hwnd, int attribute, out RECT value, int size);
        [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int MessageBox(IntPtr owner, string text, string caption, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int length);
        struct RECT { internal int Left, Top, Right, Bottom; }
        sealed class App
        {
            internal int Pid;
            internal DateTime Start;
            internal string Path, Name, Aumid, PermissionId, Digest, Revision;
            internal bool Catalog, Remembered;
            internal string Id { get { return Catalog ? (Aumid == null ? "exe-" + Hash(Path.ToUpperInvariant()) : Aumid) : Pid + "-" + Start.Ticks; } }
            internal bool Matches(App other)
            {
                if (!Catalog) return other.Pid == Pid && other.Start == Start;
                return Aumid != null ? Aumid == other.Aumid : String.Equals(Path, other.Path, StringComparison.OrdinalIgnoreCase);
            }
        }
        sealed class Window
        {
            internal IntPtr Hwnd;
            internal App App;
            internal string Id;
            internal Size Capture;
            internal uint Dpi;
            internal int Pid;
            internal DateTime Start;
            internal Size CaptureWindowSize;
            internal Point CaptureOffset;
            internal bool ModernCapture;
            bool Alive()
            {
                try { using (var process = Process.GetProcessById(Pid)) return process.StartTime == Start && !process.HasExited; }
                catch (ArgumentException) { return false; }
                catch (InvalidOperationException) { return false; }
            }
            internal Rectangle Bounds()
            {
                RECT r;
                if (!Eligible(Hwnd) || PidOf(Hwnd) != Pid || !Alive() || !GetWindowRect(Hwnd, out r))
                    throw new InvalidOperationException("Window closed or changed. List windows again.");
                return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
            }
        }
        readonly Dictionary<string, App> grants = new Dictionary<string, App>();
        readonly Dictionary<string, Window> windows = new Dictionary<string, Window>();
        static readonly int Self = Process.GetCurrentProcess().Id;
        static int PidOf(IntPtr hwnd) { int pid; GetWindowThreadProcessId(hwnd, out pid); return pid; }
        static bool Eligible(IntPtr hwnd)
        {
            int cloaked;
            return IsWindowVisible(hwnd) && PidOf(hwnd) != Self &&
                (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) != 0 || cloaked == 0);
        }
        static string Title(IntPtr hwnd)
        {
            var name = new StringBuilder(1024);
            GetWindowText(hwnd, name, name.Capacity);
            return name.ToString();
        }
        static List<IntPtr> Visible()
        {
            var handles = new List<IntPtr>();
            EnumWindows(delegate(IntPtr h, IntPtr unused) {
                if (Eligible(h) && Title(h).Length != 0) handles.Add(h);
                return true;
            }, IntPtr.Zero);
            return handles;
        }
        IEnumerable<App> Running()
        {
            var visible = Visible();
            foreach (int pid in visible.Select(PidOf).Distinct())
            {
                App app;
                try
                {
                    using (var process = Process.GetProcessById(pid))
                    {
                        var path = new StringBuilder(32768);
                        int length = path.Capacity;
                        if (!QueryFullProcessImageName(process.Handle, 0, path, ref length)) continue;
                        string name = Path.GetFileNameWithoutExtension(path.ToString());
                        if (String.Equals(name, "codex-deck-cu", StringComparison.OrdinalIgnoreCase)) continue;
                        app = new App { Pid = pid, Start = process.StartTime, Name = name, Path = CanonicalExecutable(path.ToString()),
                            Aumid = ApplicationResolver.ForWindow(visible.First(h => PidOf(h) == pid)) };
                    }
                }
                catch (ArgumentException) { continue; }
                catch (IOException) { continue; }
                catch (UnauthorizedAccessException) { continue; }
                catch (InvalidOperationException) { continue; }
                catch (System.ComponentModel.Win32Exception) { continue; }
                yield return app;
            }
        }
        object SelectApp(string selector)
        {
            var app = Resolve(selector);
            App existing;
            if (grants.TryGetValue(app.Id, out existing)) ValidateGrant(existing, true);
            else
            {
                Authorize(app);
                grants.Add(app.Id, app);
                approvedApps = grants.Values.ToArray();
            }
            return new { appHandle = app.Id };
        }
        List<Window> ListWindows(App app)
        {
            var list = new List<Window>();
            var processes = Running().Where(app.Matches).ToDictionary(a => a.Pid);
            foreach (var h in Visible().Where(h => processes.ContainsKey(PidOf(h))))
            {
                var process = processes[PidOf(h)];
                var win = windows.Values.FirstOrDefault(w => w.App == app && w.Hwnd == h && w.Pid == process.Pid && w.Start == process.Start);
                if (win == null)
                {
                    win = new Window { App = app, Hwnd = h, Pid = process.Pid, Start = process.Start, Id = Guid.NewGuid().ToString("N") };
                    windows.Add(win.Id, win);
                }
                list.Add(win);
            }
            foreach (var old in windows.Values.Where(w => w.App == app && !list.Contains(w)).ToList())
            {
                windows.Remove(old.Id);
                snapshots.Remove(old.Id);
                snapshots.Remove(app.Id);
                DropWatch(old.Id);
            }
            return list;
        }
        static object Describe(Window w)
        {
            var r = w.Bounds();
            return new { windowId = w.Id, title = Title(w.Hwnd), isFocused = GetForegroundWindow() == w.Hwnd,
                isMinimized = IsIconic(w.Hwnd), bounds = new { x = r.X, y = r.Y, width = r.Width, height = r.Height } };
        }
        static Rectangle CaptureBounds(Window w, Rectangle fallback)
        {
            RECT frame;
            if (DwmWindowBounds(w.Hwnd, 9, out frame, Marshal.SizeOf(typeof(RECT))) == 0)
                return Rectangle.FromLTRB(frame.Left, frame.Top, frame.Right, frame.Bottom);
            return fallback;
        }
        object Screenshot(Window w)
        {
            w.Capture = Size.Empty;
            var rect = w.Bounds();
            uint dpi = GetDpiForWindow(w.Hwnd);
            if (IsIconic(w.Hwnd) || rect.Width < 1 || rect.Height < 1 || (long)rect.Width * rect.Height > 24000000)
                throw new InvalidOperationException("Restore the window or reduce its size before capture.");
            bool modern = Capture.Supported;
            Rectangle bounds = modern ? CaptureBounds(w, rect) : rect;
            byte[] bytes;
            if (modern) bytes = Capture.Png(w.Hwnd, Check, (width, height) => {
                if (width != bounds.Width || height != bounds.Height) throw new InvalidOperationException("Capture dimensions changed. Capture again.");
            });
            else
            {
                // Legacy fallback captures this HWND only. Never crop the desktop.
                using (var bitmap = new Bitmap(rect.Width, rect.Height, PixelFormat.Format24bppRgb))
                using (var stream = new MemoryStream())
                {
                    using (var graphics = Graphics.FromImage(bitmap))
                    {
                        var dc = graphics.GetHdc();
                        try { if (!PrintWindow(w.Hwnd, dc, 2)) throw new InvalidOperationException("This window cannot be captured."); }
                        finally { graphics.ReleaseHdc(dc); }
                    }
                    bitmap.Save(stream, ImageFormat.Png);
                    bytes = stream.ToArray();
                }
            }
            Check();
            if (w.Bounds() != rect || (modern && CaptureBounds(w, rect) != bounds) || GetDpiForWindow(w.Hwnd) != dpi)
                throw new InvalidOperationException("Window changed. Capture again.");
            if (bytes.Length > 10000000) throw new InvalidOperationException("Screenshot too large. Use a smaller window.");
            w.Capture = bounds.Size;
            w.CaptureWindowSize = rect.Size;
            w.CaptureOffset = new Point(bounds.X - rect.X, bounds.Y - rect.Y);
            w.ModernCapture = modern;
            w.Dpi = dpi;
            return new { width = bounds.Width, height = bounds.Height, captureMethod = modern ? "windows-graphics-capture" : "print-window",
                mimeType = "image/png", data = Convert.ToBase64String(bytes) };
        }
        object Dispatch(string method, Json args)
        {
            if (method == "getCapabilities") return new { platform = "windows", systemInput = true, backgroundInput = false,
                accessibility = true, screenshots = true, consent = "application", persistentPermissions = true, launch = true,
                installedApps = true, notifications = true, activityDetection = activity.Available, graphicsCapture = Capture.Supported };
            if (method == "getDesktopActivity") return ActivityState();
            if (method == "waitForIdle")
            {
                WaitForIdle(args.Number("quietForMs", 100, 10000, 500), args.Number("timeoutMs", 100, 30000, 4000));
                return ActivityState();
            }
            if (method == "listApps") return Running().Select(a => new { id = a.Id, pid = a.Pid, name = a.Name, displayName = a.Name, isRunning = true }).ToArray();
            if (method == "findApps") return FindApps(args);
            if (method == "getApp") return SelectApp(Convert.ToString(args["selector"]));
            if (method == "getActionSchema") return ActionSchema(args.Text("action"));
            App app;
            if (!grants.TryGetValue(args.Text("appHandle"), out app)) throw new InvalidOperationException("Unapproved app. Select it again.");
            ValidateGrant(app, !verified.Contains(app.Id));
            verified.Add(app.Id);
            if (method == "launchApp") return Launch(app);
            var list = ListWindows(app);
            if (method == "listWindows") return list.Select(Describe).ToArray();
            var key = args.Text("windowId", app.Id);
            if (key != app.Id) list = list.Where(w => w.Id == key).ToList();
            if (list.Count == 0) throw new InvalidOperationException("Closed or foreign window. List windows again.");
            if (method == "getState") return Observe(key, list, args);
            if (method == "getNotifications")
            {
                if (key == app.Id) throw new ArgumentException("Select a window before collecting notifications.");
                return Notifications(list[0], args);
            }
            if (args.ContainsKey("elementId") && method != "click" && method != "mouseMove") return Action(key, method, args);
            var target = list.FirstOrDefault(w => w.Hwnd == GetForegroundWindow()) ?? list[0];
            target.Bounds();
            if (method == "show" || method == "activate")
            {
                WaitForIdle();
                ValidateGrant(app);
                target.Bounds();
                Uninterrupted();
                if (IsIconic(target.Hwnd)) ShowWindowAsync(target.Hwnd, 9);
                if (GetForegroundWindow() != target.Hwnd) SetForegroundWindow(target.Hwnd);
                for (int i = 0; i < 20 && GetForegroundWindow() != target.Hwnd; i++) Thread.Sleep(25);
                Foreground(target);
                return true;
            }
            if (method == "screenshot") return Screenshot(target);
            if ((method != "sendKeyEvent" && method != "toggleMouse") || args.Text("direction") != "up") PrepareInput();
            return Input(method, target, args);
        }
    }
}
