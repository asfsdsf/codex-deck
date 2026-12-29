using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace CodexDeck
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var port = 12001;
            var open = true;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--no-open") open = false;
                else if (args[i] != "--port" || ++i == args.Length ||
                         !int.TryParse(args[i], out port) || port < 1 || port > 65535)
                {
                    Error("Use codex-deck.cmd for other command-line options.");
                    return 1;
                }
            }

            try
            {
                // The event is also the single-instance guard. A second launch
                // never races the first one for the port, even during startup.
                string name = @"Local\CodexDeck.Open." + WindowsIdentity.GetCurrent().User.Value + "." + port;
                using (var reopen = new EventWaitHandle(false, EventResetMode.AutoReset, name, out bool first))
                {
                    if (!first)
                    {
                        if (open) reopen.Set();
                        return 0;
                    }
                    using (var tray = new Tray(reopen, port, open))
                        Application.Run(tray);
                }
                return Environment.ExitCode;
            }
            catch (Exception ex)
            {
                Error(ex.Message);
                return 1;
            }
        }

        internal static void Error(string message)
        {
            MessageBox.Show(message, "Codex Deck", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    internal sealed class Tray : ApplicationContext
    {
        // Matches WINDOWS_TRAY_UPDATE_EXIT in api/windows-tray-updates.ts.
        private const int UpdateExitCode = 75;
        private readonly string updateDir;
        private string releaseId;
        private bool trial;
        private readonly Stopwatch startup = new Stopwatch();
        private readonly EventWaitHandle reopen;
        private readonly int port;
        private readonly NotifyIcon icon = new NotifyIcon();
        private readonly ContextMenuStrip menu = new ContextMenuStrip();
        private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 250 };
        private readonly ToolStripItem status, open, restart, quit;
        private Process server;
        private volatile bool ready, addressInUse;
        private bool openWhenReady, stopping, restarting;
        private string Url => "http://127.0.0.1:" + port + "/";

        internal Tray(EventWaitHandle reopen, int port, bool showBrowser)
        {
            this.reopen = reopen;
            this.port = port;
            // Separate portable installs and ports must not switch each
            // other's releases. Keep local build paths short for pnpm.
            using (var hash = SHA256.Create())
            {
                var path = Encoding.UTF8.GetBytes(Application.ExecutablePath.ToUpperInvariant());
                var key = BitConverter.ToString(hash.ComputeHash(path), 0, 8).Replace("-", "");
                updateDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Codex Deck", "updates", key + "-" + port);
            }
            openWhenReady = showBrowser;
            status = menu.Items.Add("Starting…");
            status.Enabled = false;
            menu.Items.Add(new ToolStripSeparator());
            open = menu.Items.Add("Open Codex Deck", null, (s, e) => Open());
            restart = menu.Items.Add("Restart…", null, (s, e) => Stop(true));
            quit = menu.Items.Add("Quit…", null, (s, e) => Stop(false));
            icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += (s, e) => Open();
            icon.Visible = true;
            timer.Tick += (s, e) => Tick();
            timer.Start();
        }

        private string ReadRelease(string file)
        {
            try
            {
                string id = File.ReadAllText(Path.Combine(updateDir, file)).Trim();
                if (!Regex.IsMatch(id, @"^(source|npm)-[a-f0-9]{32}$")) return null;
                string project = ProjectDirectory(id);
                return File.Exists(Path.Combine(project, "dist", "index.js")) &&
                    File.Exists(Path.Combine(project, "dist", "web", "index.html")) ? id : null;
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }

        private string ProjectDirectory(string id)
        {
            if (id == null) return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
            string folder = Path.Combine(updateDir, "releases", id);
            return id.StartsWith("npm-", StringComparison.Ordinal)
                ? Path.Combine(folder, "node_modules", "codex-deck") : folder;
        }

        private void Start(bool afterUpdate = false, bool bundled = false)
        {
            ready = addressInUse = stopping = restarting = false;
            restart.Enabled = false;
            open.Enabled = quit.Enabled = true;
            icon.Text = status.Text = "Codex Deck is starting…";
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string runtime = Path.Combine(root, "runtime");
            string candidate = afterUpdate ? ReadRelease("pending-release") : null;
            trial = candidate != null;
            releaseId = bundled ? null : candidate ?? ReadRelease("active-release");
            var start = new ProcessStartInfo(Path.Combine(runtime, "node.exe"),
                "dist/index.js --local-only --no-open --port " + port)
            {
                UseShellExecute = false,
                WorkingDirectory = ProjectDirectory(releaseId),
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            start.EnvironmentVariables["PATH"] = runtime + ";" + start.EnvironmentVariables["PATH"];
            start.EnvironmentVariables["CODEX_DECK_WINDOWS_TRAY"] = "1";
            start.EnvironmentVariables["CODEX_DECK_WINDOWS_UPDATE_DIR"] = updateDir;
            start.EnvironmentVariables["CODEX_DECK_WINDOWS_RELEASE"] = releaseId ?? "";
            server = new Process { StartInfo = start };
            // Only our own child's successful bind can make the tray ready.
            // Never open an unknown listener or stop a process by port number.
            server.OutputDataReceived += (s, e) => {
                if (e.Data == "CODEX_DECK_READY " + port) ready = true;
            };
            server.ErrorDataReceived += (s, e) => {
                if (e.Data != null && e.Data.Contains("EADDRINUSE")) addressInUse = true;
            };
            try
            {
                server.Start();
                server.BeginOutputReadLine();
                server.BeginErrorReadLine();
                startup.Restart();
                timer.Start();
            }
            catch (Exception ex)
            {
                Fail("Could not launch Codex Deck. Extract the entire ZIP into one folder.\n\n" + ex.Message);
            }
        }

        private void Tick()
        {
            if (server == null)
            {
                Start();
                return;
            }
            if (server.HasExited)
            {
                timer.Stop();
                server.WaitForExit(); // Flush asynchronous stdout/stderr callbacks.
                int exitCode = server.ExitCode;
                server.Dispose();
                server = null;
                if (restarting) Start();
                else if (stopping) ExitThread();
                else if (ready && exitCode == UpdateExitCode) Start(afterUpdate: true);
                // An unbootable update must not strand the user. The child
                // promotes its release only after binding the requested port.
                else if (!ready && !addressInUse && releaseId != null) Start(bundled: !trial);
                else Fail(addressInUse
                    ? "Port " + port + " is in use. Close the other app or copy of Deck and try again."
                    : "Codex Deck stopped unexpectedly. Check that you extracted the full ZIP and try again.");
                return;
            }
            if (stopping) return;
            if (reopen.WaitOne(0)) openWhenReady = true;
            if (!ready)
            {
                if (releaseId != null && startup.Elapsed > TimeSpan.FromSeconds(40))
                {
                    // This is the specific child we launched, never a process
                    // found by port. A bad release may never speak the protocol.
                    try { server.Kill(); } catch (InvalidOperationException) { }
                }
                return;
            }
            if (!restart.Enabled)
            {
                restart.Enabled = true;
                icon.Text = status.Text = "Codex Deck is running on port " + port;
            }
            if (openWhenReady) Open();
        }

        private void Open()
        {
            if (stopping) return;
            openWhenReady = !ready;
            if (!ready || server.HasExited) return;
            try { Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true }); }
            catch { Program.Error("Open " + Url + " in your browser."); }
        }

        private void Stop(bool restartAfter)
        {
            if (stopping) return;
            var question = (restartAfter ? "Restart" : "Quit") + " Codex Deck? This can interrupt active turns in all tabs.";
            if (MessageBox.Show(question, "Codex Deck", MessageBoxButtons.YesNo,
                MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            if (server == null) return;
            restarting = restartAfter;
            stopping = true;
            open.Enabled = restart.Enabled = quit.Enabled = false;
            icon.Text = status.Text = restarting ? "Restarting Codex Deck…" : "Stopping Codex Deck…";
            // EOF also arrives if the launcher exits unexpectedly.
            server.StandardInput.Close();
        }

        private void Fail(string message)
        {
            timer.Stop();
            Environment.ExitCode = 1;
            icon.Visible = false;
            Program.Error(message);
            ExitThread();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                timer.Dispose();
                server?.Dispose();
                icon.Dispose();
                menu.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
