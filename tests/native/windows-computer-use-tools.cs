using System;
using System.Text;
using System.Runtime.InteropServices;
public static class DeckNativeTest {
 public delegate bool EnumWindow(IntPtr hwnd, IntPtr arg);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow call,IntPtr arg);
 [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd,EnumWindow call,IntPtr arg);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int length);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd,int msg,IntPtr wp,StringBuilder text,int flags,int timeout,out IntPtr result);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd,int msg,IntPtr wp,IntPtr lp);
 public static bool Confirm(int pid,string path,string button){
  bool sent=false;
  EnumWindows(delegate(IntPtr hwnd,IntPtr a){
   int p;GetWindowThreadProcessId(hwnd,out p);if(p!=pid||!IsWindowVisible(hwnd))return true;
   var title=new StringBuilder(512);GetWindowText(hwnd,title,512);
   if(title.ToString()!="Codex Deck app permission")return true;
   bool valid=false;IntPtr target=IntPtr.Zero;
   EnumChildWindows(hwnd,delegate(IntPtr c,IntPtr b){
    var text=new StringBuilder(8192);IntPtr result;SendMessageTimeout(c,13,new IntPtr(8192),text,2,500,out result);
    if(text.ToString().Contains(path)&&text.ToString().StartsWith("Allow Codex to read, capture, launch and control this app?"))valid=true;
    if(text.ToString()==button)target=c;
    return true;
   },IntPtr.Zero);
   if(valid&&target!=IntPtr.Zero)sent=PostMessage(target,0xF5,IntPtr.Zero,IntPtr.Zero);
   return !sent;
  },IntPtr.Zero);return sent;
 }
 public static string Windows(int pid){
  string result="";EnumWindows(delegate(IntPtr hwnd,IntPtr a){int p;GetWindowThreadProcessId(hwnd,out p);if(p==pid){var t=new StringBuilder(1024);GetWindowText(hwnd,t,1024);result+=hwnd+" "+t+" visible="+IsWindowVisible(hwnd)+"\n";}return true;},IntPtr.Zero);return result;
 }

 [StructLayout(LayoutKind.Sequential)] struct PropertyKey { internal Guid Format; internal uint Id; }
 [StructLayout(LayoutKind.Explicit,Size=24)] struct Variant { [FieldOffset(0)] internal ushort Type; [FieldOffset(8)] internal IntPtr Text; }
 [ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface IPropertyStore {
  [PreserveSig] int GetCount(out uint count);
  [PreserveSig] int GetAt(uint index,out PropertyKey key);
  [PreserveSig] int GetValue(ref PropertyKey key,out Variant value);
  [PreserveSig] int SetValue(ref PropertyKey key,ref Variant value);
  [PreserveSig] int Commit();
 }
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SHGetPropertyStoreFromParsingName(string name,IntPtr context,uint flags,ref Guid iid,out IPropertyStore store);
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern void SHChangeNotify(uint change,uint flags,string item,IntPtr other);
 public static void SetShortcutAppId(string path,string id){
  var iid=typeof(IPropertyStore).GUID;IPropertyStore store;
  Marshal.ThrowExceptionForHR(SHGetPropertyStoreFromParsingName(path,IntPtr.Zero,2,ref iid,out store));
  var value=new Variant{Type=31,Text=Marshal.StringToCoTaskMemUni(id)};
  try {var key=new PropertyKey{Format=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),Id=5};Marshal.ThrowExceptionForHR(store.SetValue(ref key,ref value));Marshal.ThrowExceptionForHR(store.Commit());}
  finally {Marshal.FreeCoTaskMem(value.Text);Marshal.FinalReleaseComObject(store);}
  SHChangeNotify(2,0x1005,path,IntPtr.Zero);
 }
 public static bool Stop(int pid){
  bool sent=false;
  EnumWindows(delegate(IntPtr h,IntPtr a){int p;GetWindowThreadProcessId(h,out p);if(p!=pid)return true;
   var title=new StringBuilder(512);GetWindowText(h,title,512);if(title.ToString()!="Codex Deck Computer Use")return true;
   EnumChildWindows(h,delegate(IntPtr c,IntPtr b){var text=new StringBuilder(128);GetWindowText(c,text,128);if(text.ToString()=="Stop (Esc)")sent=PostMessage(c,0xF5,IntPtr.Zero,IntPtr.Zero);return true;},IntPtr.Zero);return !sent;
  },IntPtr.Zero);return sent;
 }
}
