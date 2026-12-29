// Adapted from DeepSeek Harness ApplicationResolver.cs. MIT, copyright (c) 2026 DeepSeek.
// See THIRD-PARTY-NOTICES.md in this directory.
using System;
using System.Runtime.InteropServices;

namespace CodexDeck.ComputerUse
{
    internal static class ApplicationResolver
    {
        [ComImport, Guid("DE25675A-72DE-44B4-9373-05170450C140"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IApplicationResolver
        {
            [PreserveSig] int GetAppIDForShortcut(IntPtr item, out IntPtr id);
            [PreserveSig] int GetAppIDForShortcutObject(IntPtr link, IntPtr item, out IntPtr id);
            [PreserveSig] int GetAppIDForWindow(IntPtr window, out IntPtr id, IntPtr prevent, IntPtr explicitId, IntPtr valid);
            [PreserveSig] int GetAppIDForProcess(uint process, out IntPtr id, IntPtr prevent, IntPtr explicitId, IntPtr valid);
            [PreserveSig] int GetShortcutForProcess(uint process, out IntPtr item);
            [PreserveSig] int GetBestShortcutForAppID([MarshalAs(UnmanagedType.LPWStr)] string id, out IntPtr item);
            [PreserveSig] int GetBestShortcutAndAppIDForAppPath([MarshalAs(UnmanagedType.LPWStr)] string path, out IntPtr item, out IntPtr id);
        }
        internal static string ForWindow(IntPtr hwnd)
        {
            object instance = null;
            IntPtr value = IntPtr.Zero;
            try
            {
                instance = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("660B90C8-73A9-4B58-8CAE-355B7F55341B"), true));
                return ((IApplicationResolver)instance).GetAppIDForWindow(hwnd, out value, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero) >= 0 && value != IntPtr.Zero ? Marshal.PtrToStringUni(value) : null;
            }
            catch (COMException) { return null; }
            catch (InvalidCastException) { return null; }
            finally
            {
                if (value != IntPtr.Zero) Marshal.FreeCoTaskMem(value);
                if (instance != null && Marshal.IsComObject(instance)) Marshal.FinalReleaseComObject(instance);
            }
        }
    }
}
