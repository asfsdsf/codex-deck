// Adapted from DeepSeek Harness DesktopActivity.cs. MIT, copyright (c) 2026 DeepSeek.
// See THIRD-PARTY-NOTICES.md in this directory.
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace CodexDeck.ComputerUse
{
    // Observe timestamps only. Keyboard contents, device IDs and coordinates are never retained.
    internal sealed class DesktopActivity : NativeWindow, IDisposable
    {
        internal const uint AgentInputTag = 0x43444355;
        [StructLayout(LayoutKind.Sequential)] struct Device { internal ushort Page, Usage; internal uint Flags; internal IntPtr Target; }
        [StructLayout(LayoutKind.Sequential)] struct Header { internal uint Type, Size; internal IntPtr Device, Parameter; }
        [StructLayout(LayoutKind.Explicit, Size = 24)] struct Payload
        {
            [FieldOffset(20)] internal uint MouseExtra;
            [FieldOffset(12)] internal uint KeyboardExtra;
        }
        [StructLayout(LayoutKind.Sequential)] struct Packet { internal Header Header; internal Payload Data; }
        [StructLayout(LayoutKind.Sequential)] struct LastInputInfo { internal uint Size, Tick; }
        [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(Device[] devices, uint count, uint size);
        [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr input, uint command, out Packet packet, ref uint size, uint headerSize);
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInputInfo input);
        [DllImport("user32.dll")] static extern uint GetMessageTime();
        [DllImport("kernel32.dll")] internal static extern long GetTickCount64();
        readonly uint headerSize = (uint)Marshal.SizeOf(typeof(Header));
        long lastInput;
        volatile bool unreadable;
        bool registered;
        internal DesktopActivity()
        {
            try
            {
                CreateHandle(new CreateParams { Parent = new IntPtr(-3) });
                Register(0x100, Handle);
                registered = true;
                var initial = new LastInputInfo { Size = (uint)Marshal.SizeOf(typeof(LastInputInfo)) };
                if (!GetLastInputInfo(ref initial)) throw new InvalidOperationException("Windows could not observe desktop input.");
                lastInput = Expand(initial.Tick);
            }
            catch (Exception) { unreadable = true; } // Reads and releases remain available.
        }
        static void Register(uint flags, IntPtr target)
        {
            var devices = new[] { new Device { Page = 1, Usage = 2, Flags = flags, Target = target }, new Device { Page = 1, Usage = 6, Flags = flags, Target = target } };
            if (!RegisterRawInputDevices(devices, (uint)devices.Length, (uint)Marshal.SizeOf(typeof(Device))))
                throw new InvalidOperationException("Windows could not observe desktop input.");
        }
        static long Expand(uint tick) { long now = GetTickCount64(); return now - unchecked((uint)now - tick); }
        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0xFF)
            {
                uint size = (uint)Marshal.SizeOf(typeof(Packet));
                Packet packet;
                if (GetRawInputData(message.LParam, 0x10000003, out packet, ref size, headerSize) == uint.MaxValue) unreadable = true;
                else if ((packet.Header.Type == 0 && (packet.Header.Device != IntPtr.Zero || packet.Data.MouseExtra != AgentInputTag)) ||
                    (packet.Header.Type == 1 && (packet.Header.Device != IntPtr.Zero || packet.Data.KeyboardExtra != AgentInputTag)))
                {
                    long time = Expand(GetMessageTime());
                    Interlocked.Exchange(ref lastInput, Math.Max(Interlocked.Read(ref lastInput), time));
                }
            }
            base.WndProc(ref message);
        }
        internal bool Available { get { return !unreadable; } }
        internal long LastInput
        {
            get
            {
                if (unreadable) throw new InvalidOperationException("Windows could not classify desktop input. Restart Computer use before sending input.");
                return Interlocked.Read(ref lastInput);
            }
        }
        internal long IdleMilliseconds { get { return Math.Max(0, GetTickCount64() - LastInput); } }
        public void Dispose()
        {
            try { if (registered) Register(1, IntPtr.Zero); }
            finally { if (Handle != IntPtr.Zero) DestroyHandle(); }
        }
    }

    internal sealed partial class Desktop
    {
        DesktopActivity activity;
        long admittedInput;
        object ActivityState() { return new { available = activity.Available, idleMs = activity.Available ? (long?)activity.IdleMilliseconds : null, quietForMs = 500 }; }
        void WaitForIdle(int quietForMs = 500, int timeoutMs = 2000)
        {
            long deadline = DesktopActivity.GetTickCount64() + timeoutMs;
            while (true)
            {
                Check();
                if (activity.IdleMilliseconds >= quietForMs) break;
                if (DesktopActivity.GetTickCount64() >= deadline) throw new InvalidOperationException("User is active on the Windows desktop. No input was sent. Wait for the user before continuing.");
                Thread.Sleep(25);
            }
            admittedInput = activity.LastInput;
        }
        void PrepareInput()
        {
            if (held.Count == 0) WaitForIdle();
            else Uninterrupted();
        }
        void Uninterrupted()
        {
            Check();
            if (activity.LastInput > admittedInput) throw new InvalidOperationException("User input interrupted this program. Release inputs and reobserve before continuing.");
        }
    }
}
