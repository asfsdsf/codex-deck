using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

namespace CodexDeck.ComputerUse
{
    internal sealed partial class Desktop
    {
        // Decisions belong to this Windows user and are shared by all Deck homes.
        // Only the native consent dialog can add an allow decision. HTTP can revoke.
        sealed class Permission
        {
            public string Id { get; set; }
            public string Name { get; set; }
            public string Path { get; set; }
            public string Digest { get; set; }
            public string UpdatedAt { get; set; }
            public string Revision { get; set; }
            public bool Allowed { get; set; }
        }
        static string PermissionsFile { get { return Path.Combine(Folder, "permissions.json"); } }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint size, uint flags);

        static string Hash(string value)
        {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
        }
        static string CanonicalExecutable(string path)
        {
            if (!Path.IsPathRooted(path) || path.StartsWith(@"\\.\", StringComparison.Ordinal) ||
                !String.Equals(Path.GetExtension(path), ".exe", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Select an existing absolute .exe path, without arguments.");
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            {
                var text = new StringBuilder(32768);
                uint length = GetFinalPathNameByHandle(file.SafeFileHandle, text, (uint)text.Capacity, 0);
                if (length == 0 || length >= text.Capacity) throw new IOException("The executable identity is unavailable.");
                string result = text.ToString();
                if (result.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) result = @"\\" + result.Substring(8);
                else if (result.StartsWith(@"\\?\", StringComparison.Ordinal)) result = result.Substring(4);
                if (!String.Equals(Path.GetExtension(result), ".exe", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("The selected file must resolve to an .exe.");
                return result;
            }
        }
        static string Digest(string path)
        {
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
        }
        static T WithPermissions<T>(Func<List<Permission>, T> operation)
        {
            using (var mutex = new Mutex(false, @"Local\CodexDeck.ComputerUse.Permissions"))
            {
                try { if (!mutex.WaitOne(3000)) throw new IOException("Permission settings are busy. Try again."); }
                catch (AbandonedMutexException) { }
                try
                {
                    var list = File.Exists(PermissionsFile) ? new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<List<Permission>>(File.ReadAllText(PermissionsFile)) : new List<Permission>();
                    if (list == null || list.Count > 10000 || list.Any(p => p == null || p.Id == null || p.Revision == null))
                        throw new IOException("Computer-use permission settings are invalid.");
                    return operation(list);
                }
                finally { mutex.ReleaseMutex(); }
            }
        }
        static void SavePermissions(List<Permission> list)
        {
            Directory.CreateDirectory(Folder);
            string temp = PermissionsFile + "." + Guid.NewGuid().ToString("N");
            try
            {
                File.WriteAllText(temp, new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(list), new UTF8Encoding(false));
                if (File.Exists(PermissionsFile)) File.Replace(temp, PermissionsFile, null);
                else File.Move(temp, PermissionsFile);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
        static object SavedPermissions()
        {
            return WithPermissions(list => list.Where(p => p.Allowed).Select(p => new { id = p.Id, name = p.Name, path = p.Path, updatedAt = p.UpdatedAt }).ToArray());
        }
        static object RevokePermission(string id)
        {
            if (id != "all" && (id == null || id.Length != 64 || id.Any(c => !Uri.IsHexDigit(c)))) throw new ArgumentException("Invalid permission id.");
            return WithPermissions<object>(list => {
                foreach (var record in list.Where(p => id == "all" || p.Id == id))
                {
                    record.Allowed = false;
                    record.Revision = Guid.NewGuid().ToString("N");
                    record.UpdatedAt = DateTime.UtcNow.ToString("o");
                }
                SavePermissions(list);
                return new { message = "Permission revoked. New access requires approval on Windows." };
            });
        }
        void Authorize(App app)
        {
            app.Path = app.Path == null ? null : CanonicalExecutable(app.Path);
            string identity = app.Catalog && app.Aumid != null ? "aumid\0" + app.Aumid : "exe\0" + app.Path.ToUpperInvariant();
            app.PermissionId = Hash(identity);
            app.Digest = app.Path == null ? Hash(identity) : Digest(app.Path);
            var saved = WithPermissions(list => list.SingleOrDefault(p => p.Id == app.PermissionId));
            app.Revision = saved == null ? null : saved.Revision;
            if (saved != null && saved.Allowed && saved.Digest == app.Digest) { app.Remembered = true; return; }
            int decision = 0;
            bar.Invoke((Action)delegate { decision = Consent(app); });
            Check();
            if (decision == 0) throw new InvalidOperationException("User declined access. Stop and ask the user how to proceed.");
            if (app.Path != null && Digest(app.Path) != app.Digest) throw new InvalidOperationException("The executable changed during approval. Select it again.");
            WithPermissions<object>(list => {
                var current = list.SingleOrDefault(p => p.Id == app.PermissionId);
                if ((current == null ? null : current.Revision) != app.Revision) throw new InvalidOperationException("Permissions changed during approval. Select the app again.");
                if (decision == 2)
                {
                    if (current != null) list.Remove(current);
                    var record = new Permission { Id = app.PermissionId, Name = app.Name, Path = app.Path ?? ("shell:AppsFolder\\" + app.Aumid), Digest = app.Digest,
                        Allowed = true, Revision = Guid.NewGuid().ToString("N"), UpdatedAt = DateTime.UtcNow.ToString("o") };
                    list.Add(record);
                    SavePermissions(list);
                    app.Revision = record.Revision;
                    app.Remembered = true;
                }
                return null;
            });
        }
        static int Consent(App app)
        {
            using (var dialog = new Form { Text = "Codex Deck app permission", Width = 600, Height = 310, StartPosition = FormStartPosition.CenterScreen,
                FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, TopMost = true, Font = SystemFonts.MessageBoxFont, AutoScaleMode = AutoScaleMode.Dpi })
            {
                var body = new TextBox { Multiline = true, ReadOnly = true, BorderStyle = BorderStyle.None, BackColor = SystemColors.Control,
                    Dock = DockStyle.Fill, Text = "Allow Codex to read, capture, launch and control this app?\r\n\r\n" + app.Name + "\r\n" + (app.Path ?? app.Aumid) + (app.Catalog && app.Aumid != null ? "\r\nApplication ID " + app.Aumid : "") +
                    (app.Pid == 0 ? "" : "\r\nProcess " + app.Pid) + "\r\n\r\nAlways allow remembers this application for all Deck homes on this Windows account. Revoke it in Settings → Computer use." };
                var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 48, FlowDirection = FlowDirection.RightToLeft };
                var deny = new Button { Text = "Deny", AutoSize = true, DialogResult = DialogResult.Cancel };
                var once = new Button { Text = "Allow once", AutoSize = true, DialogResult = DialogResult.Yes };
                var always = new Button { Text = "Always allow", AutoSize = true, DialogResult = DialogResult.OK };
                buttons.Controls.Add(deny); buttons.Controls.Add(once); buttons.Controls.Add(always);
                dialog.Padding = new Padding(16); dialog.Controls.Add(body); dialog.Controls.Add(buttons);
                dialog.AcceptButton = deny; dialog.CancelButton = deny;
                var result = dialog.ShowDialog();
                return result == DialogResult.OK ? 2 : result == DialogResult.Yes ? 1 : 0;
            }
        }
        void ValidateGrant(App app, bool verifyBinary = false)
        {
            var saved = WithPermissions(list => list.SingleOrDefault(p => p.Id == app.PermissionId));
            if ((saved == null ? null : saved.Revision) != app.Revision || (app.Remembered && (saved == null || !saved.Allowed || saved.Digest != app.Digest)))
                throw new InvalidOperationException("Application permission was revoked. Stop and ask the user how to proceed.");
            if (verifyBinary && app.Path != null && Digest(app.Path) != app.Digest)
                throw new InvalidOperationException("The application executable changed. Select it again for approval.");
        }
    }
}
