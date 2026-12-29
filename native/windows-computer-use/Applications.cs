using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using Json = System.Collections.Generic.Dictionary<string, object>;

namespace CodexDeck.ComputerUse
{
    internal sealed partial class Desktop
    {
        List<App> catalog;
        DateTime catalogAt;
        List<App> Installed(bool refresh = false)
        {
            if (!refresh && catalog != null && (DateTime.UtcNow - catalogAt).TotalSeconds < 30) return catalog;
            var result = new List<App>();
            // Shell application catalog is available without PowerShell or a Windows SDK.
            // Keep Shell COM objects on a dedicated STA and release each enumeration object.
            OnSta(delegate {
                object shell = null, folder = null, items = null;
                try
                {
                    shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application", true));
                    folder = ((dynamic)shell).NameSpace("shell:AppsFolder");
                    if (folder == null) throw new InvalidOperationException("Windows' application catalog is unavailable. Start Explorer and retry.");
                    items = ((dynamic)folder).Items();
                    int count = Math.Min(3000, (int)((dynamic)items).Count);
                    for (int i = 0; i < count; i++)
                    {
                        object item = null;
                        try
                        {
                            item = ((dynamic)items).Item(i);
                            string id = Convert.ToString(((dynamic)item).ExtendedProperty("System.AppUserModel.ID"));
                            string name = Convert.ToString(((dynamic)item).Name);
                            string target = Convert.ToString(((dynamic)item).ExtendedProperty("System.Link.TargetParsingPath"));
                            if (String.IsNullOrEmpty(target)) target = Convert.ToString(((dynamic)item).Path);
                            string executable = null;
                            if (!String.IsNullOrEmpty(target) && Path.IsPathRooted(target) && String.Equals(Path.GetExtension(target), ".exe", StringComparison.OrdinalIgnoreCase) && File.Exists(target))
                                executable = CanonicalExecutable(target);
                            if (Path.IsPathRooted(id ?? "") && executable == null) continue;
                            if (!String.IsNullOrWhiteSpace(id) || executable != null)
                                result.Add(new App { Aumid = String.IsNullOrWhiteSpace(id) ? null : id, Path = executable, Name = name, Catalog = true });
                        }
                        catch (COMException) { } // Individual stale shortcuts can disappear during enumeration.
                        catch (IOException) { }
                        catch (UnauthorizedAccessException) { }
                        finally { if (item != null && Marshal.IsComObject(item)) Marshal.FinalReleaseComObject(item); }
                    }
                }
                finally
                {
                    foreach (var com in new[] { items, folder, shell }) if (com != null && Marshal.IsComObject(com)) Marshal.FinalReleaseComObject(com);
                }
            });
            catalog = result.GroupBy(a => a.Id).Select(g => g.First()).ToList();
            catalogAt = DateTime.UtcNow;
            return catalog;
        }
        object FindApps(Json args)
        {
            string query = args.ContainsKey("query") && args["query"] != null ? args.Text("query") : "";
            if (query.Length > 2048 || (query.Length > 0 && String.IsNullOrWhiteSpace(query))) throw new ArgumentException("Use a nonempty application name, id or absolute .exe path.");
            var running = Running().ToList();
            IEnumerable<App> matches;
            if (Path.IsPathRooted(query))
            {
                string path = CanonicalExecutable(query);
                matches = new[] { new App { Path = path, Name = Path.GetFileNameWithoutExtension(path), Catalog = true } };
            }
            else matches = Installed().Concat(running.Where(a => !Installed().Any(c => c.Matches(a))))
                .Where(a => a.Name.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0 || a.Id.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0 ||
                    (a.Path != null && a.Path.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0));
            return matches.Take(3000).Select(a => new { id = a.Id, name = a.Name, displayName = a.Name, executablePath = a.Path, appUserModelId = a.Aumid,
                isRunning = running.Any(a.Matches) }).ToArray();
        }
        App Resolve(string selector)
        {
            if (Path.IsPathRooted(selector))
            {
                string path = CanonicalExecutable(selector);
                return new App { Path = path, Name = Path.GetFileNameWithoutExtension(path), Catalog = true };
            }
            var running = Running().ToList();
            var matches = running.Where(a => a.Id == selector || a.Pid.ToString() == selector ||
                String.Equals(a.Name, selector, StringComparison.OrdinalIgnoreCase) || String.Equals(a.Path, selector, StringComparison.OrdinalIgnoreCase)).ToList();
            if (matches.Count == 0)
            {
                matches = Installed().Where(a => a.Id == selector || String.Equals(a.Name, selector, StringComparison.OrdinalIgnoreCase)).ToList();
            }
            if (matches.Count != 1) throw new InvalidOperationException("Select one exact id from listApps() or findApps(), or an absolute .exe path.");
            return matches[0];
        }
        object Launch(App app)
        {
            if (app.Catalog && app.Aumid != null)
            {
                var current = Installed(true).SingleOrDefault(a => a.Aumid == app.Aumid);
                if (current == null || !String.Equals(current.Path, app.Path, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("The installed application target changed. Reset and select it again for approval.");
            }
            ValidateGrant(app, true);
            WaitForIdle();
            Check();
            ValidateGrant(app, true);
            Uninterrupted();
            if (!app.Catalog && Running().Any(app.Matches)) return new { launched = false, alreadyRunning = true, pid = app.Pid };
            if (app.Aumid == null || !app.Catalog)
            {
                using (var process = Process.Start(new ProcessStartInfo(app.Path) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(app.Path) }))
                {
                    // Installed selections remain bound to the executable, including secondary windows.
                    // A process selection retains its original process identity.
                    return new { launched = true, pid = process == null ? 0 : process.Id };
                }
            }
            // BindToHandler through the Shell supports both packaged and registered Win32 apps.
            // The ID came from AppsFolder. No command line or caller-supplied arguments are accepted.
            bar.Invoke((Action)delegate {
                object shell = null;
                try
                {
                    shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application", true));
                    ValidateGrant(app);
                    Uninterrupted();
                    ((dynamic)shell).ShellExecute("shell:AppsFolder\\" + app.Aumid, "", "", "open", 1);
                }
                finally { if (shell != null && Marshal.IsComObject(shell)) Marshal.FinalReleaseComObject(shell); }
            });
            return new { launched = true };
        }
    }
}
