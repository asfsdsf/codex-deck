using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Json = System.Collections.Generic.Dictionary<string, object>;

namespace CodexDeck.ComputerUse
{
    internal sealed partial class Desktop
    {
        [StructLayout(LayoutKind.Sequential)] struct Event { internal uint Type; internal Payload Data; }
        [StructLayout(LayoutKind.Explicit)] struct Payload
        {
            [FieldOffset(0)] internal Mouse Mouse;
            [FieldOffset(0)] internal Keyboard Key;
        }
        #pragma warning disable 0649 // Reserved SendInput fields must be zero.
        struct Mouse { internal int X, Y, Data, Flags, Time; internal UIntPtr Extra; }
        struct Keyboard { internal ushort Code, Scan; internal int Flags, Time; internal UIntPtr Extra; }
        #pragma warning restore 0649
        [DllImport("user32.dll")] static extern uint SendInput(uint count, Event[] events, int size);
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, int flags);
        readonly Dictionary<int, Event> held = new Dictionary<int, Event>();
        Window heldTarget;
        static Event Key(int code, bool up, ushort scan = 0)
        {
            var e = new Event { Type = 1 };
            e.Data.Key.Extra = new UIntPtr(DesktopActivity.AgentInputTag);
            e.Data.Key.Code = (ushort)code;
            e.Data.Key.Scan = scan;
            e.Data.Key.Flags = (up ? 2 : 0) | (code == 0 ? 4 : code >= 33 && code <= 46 ? 1 : 0);
            return e;
        }
        static Event Pointer(int flags, int data = 0)
        {
            var e = new Event();
            e.Data.Mouse.Extra = new UIntPtr(DesktopActivity.AgentInputTag);
            e.Data.Mouse.Flags = flags;
            e.Data.Mouse.Data = data;
            return e;
        }
        static void Foreground(Window w)
        {
            w.Bounds();
            if (GetForegroundWindow() != w.Hwnd || IsIconic(w.Hwnd)) throw new InvalidOperationException("Target is not foreground. Ask the user to focus it, then check getWindows().");
        }
        static void Hit(Window w, Point point)
        {
            if (!w.Bounds().Contains(point) || GetAncestor(WindowFromPoint(point), 2) != w.Hwnd)
                throw new InvalidOperationException("Point is outside the selected window or covered by another window.");
        }
        void Ready(Window w)
        {
            Check();
            Foreground(w);
            if (activity.LastInput > admittedInput) throw new InvalidOperationException("User input interrupted this action. Reobserve before continuing.");
            if (heldTarget != null && heldTarget != w) throw new InvalidOperationException("Release held inputs before switching windows.");
            foreach (var code in new[] { 1, 2, 4, 16, 17, 18, 91, 92 })
                if (GetAsyncKeyState(code) < 0 && !held.ContainsKey(code)) throw new InvalidOperationException("User input in progress. Ask before retrying.");
        }
        void Send(Window w, params Event[] events)
        {
            lock (held)
            {
                Ready(w);
                if (SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Event))) != events.Length)
                    throw new InvalidOperationException("Windows blocked input to this window.");
            }
        }
        void ReleaseInputs()
        {
            lock (held)
            {
                foreach (int code in held.Keys.Reverse().ToArray()) Release(code);
            }
        }
        void Release(int code)
        {
            lock (held)
            {
                Event up;
                if (!held.TryGetValue(code, out up)) throw new InvalidOperationException("Input was not held by this program.");
                SendInput(1, new[] { up }, Marshal.SizeOf(typeof(Event)));
                held.Remove(code);
                if (held.Count == 0) heldTarget = null;
            }
        }
        void Down(Window w, int code)
        {
            lock (held)
            {
                if (held.ContainsKey(code) || GetAsyncKeyState(code) < 0) throw new InvalidOperationException("Input is already down.");
                int button = code == 1 ? 2 : code == 2 ? 8 : code == 4 ? 32 : 0;
                if (button != 0) Hit(w, Cursor.Position);
                Send(w, button == 0 ? Key(code, false) : Pointer(button));
                held.Add(code, button == 0 ? Key(code, true) : Pointer(button * 2));
                heldTarget = w;
            }
        }
        static int KeyCode(string name)
        {
            switch (name.ToLowerInvariant())
            {
                case "ctrl": case "control": return 17;
                case "alt": case "option": return 18;
                case "shift": return 16;
                case "backspace": return 8;
                case "return": return 13;
                case "arrowup": return 38;
                case "arrowdown": return 40;
                case "arrowleft": return 37;
                case "arrowright": return 39;
            }
            if (name.Length == 1 && name[0] >= '0' && name[0] <= '9') return name[0];
            Keys key;
            if (Enum.TryParse(name, true, out key) && Enum.GetName(typeof(Keys), key) != null &&
                ((key >= Keys.A && key <= Keys.Z) || (key >= Keys.F1 && key <= Keys.F24) ||
                (key >= Keys.Space && key <= Keys.Down) || key == Keys.Insert || key == Keys.Delete || key == Keys.Enter || key == Keys.Tab)) return (int)key;
            throw new ArgumentException("Unsupported key. Use letters, digits, navigation keys, Ctrl, Alt or Shift. Esc is reserved to stop.");
        }
        Point PointFor(Window w, Json args, string x, string y)
        {
            var r = w.Bounds();
            if (args.ContainsKey("elementId"))
            {
                var b = Lookup(w.Id, args).Element.Current.BoundingRectangle;
                if (b.IsEmpty) throw new InvalidOperationException("Element has no bounds.");
                return new Point((int)(b.X + b.Width / 2), (int)(b.Y + b.Height / 2));
            }
            if (args.Flag("relative"))
            {
                var frame = Capture.Supported ? CaptureBounds(w, r) : r;
                return new Point(frame.X + args.Number(x, 0, 999) * frame.Width / 1000, frame.Y + args.Number(y, 0, 999) * frame.Height / 1000);
            }
            if (w.CaptureWindowSize != r.Size || w.Capture.IsEmpty || w.Dpi != GetDpiForWindow(w.Hwnd)) throw new InvalidOperationException("Call getScreenshot() after resizing or changing scale.");
            if (w.ModernCapture)
            {
                var frame = CaptureBounds(w, r);
                if (frame.Size != w.Capture || new Point(frame.X - r.X, frame.Y - r.Y) != w.CaptureOffset)
                    throw new InvalidOperationException("Window frame changed. Capture again.");
            }
            return new Point(r.X + w.CaptureOffset.X + args.Number(x, 0, w.Capture.Width - 1), r.Y + w.CaptureOffset.Y + args.Number(y, 0, w.Capture.Height - 1));
        }
        void Move(Window w, Point point)
        {
            Ready(w);
            Hit(w, point);
            var desktop = SystemInformation.VirtualScreen;
            var move = Pointer(0x8000 | 0x4000 | 1); // Absolute physical virtual-desktop coordinates.
            move.Data.Mouse.X = (int)(((long)point.X - desktop.X) * 65536 / desktop.Width + 65536 / (2 * desktop.Width));
            move.Data.Mouse.Y = (int)(((long)point.Y - desktop.Y) * 65536 / desktop.Height + 65536 / (2 * desktop.Height));
            Send(w, move);
            if (Cursor.Position != point) throw new InvalidOperationException("Cursor moved. Check the window again.");
        }
        static int Button(Json args)
        {
            switch (args.Text("mouseButton", "left"))
            {
                case "left": return 1;
                case "right": return 2;
                case "middle": return 4;
                default: throw new ArgumentException("Invalid mouseButton.");
            }
        }
        object Input(string method, Window w, Json args)
        {
            if (args.ContainsKey("useSystemInput") && !args.Flag("useSystemInput")) throw new ArgumentException("Windows requires foreground input.");
            if (method == "sendKeyEvent" || method == "toggleMouse")
            {
                int code = method == "sendKeyEvent" ? KeyCode(args.Text("key")) : Button(args);
                string direction = args.Text("direction");
                if (direction == "down") Down(w, code);
                else if (direction == "up" && heldTarget == w) Release(code);
                else throw new ArgumentException("Invalid direction or input target.");
                return true;
            }
            Ready(w);
            if (method == "typeText" || method == "paste")
            {
                if (args.Text("format", "text") != "text") throw new ArgumentException("Only plain text is supported.");
                string text = args.Text("text");
                if (text.Length > 16000) throw new ArgumentException("Send at most 16000 characters at once.");
                foreach (char ch in text) Send(w, Key(0, false, ch), Key(0, true, ch));
                return true;
            }
            var modifiers = new Stack<int>();
            try
            {
                if (args.ContainsKey("modifiers")) foreach (string name in (IEnumerable)args["modifiers"])
                {
                    int code = KeyCode(name);
                    if (code < 16 || code > 18) throw new ArgumentException("Invalid modifier.");
                    Down(w, code);
                    modifiers.Push(code);
                }
                if (method == "pressKey")
                {
                    int code = KeyCode(args.Text("key"));
                    Down(w, code);
                    Release(code);
                    return true;
                }
                if (method != "click" && method != "mouseMove" && method != "drag" && method != "scroll") throw new ArgumentException("Unsupported operation.");
                bool drag = method == "drag";
                var from = PointFor(w, args, drag ? "fromX" : "x", drag ? "fromY" : "y");
                var to = drag ? PointFor(w, args, "toX", "toY") : from;
                Hit(w, to);
                Move(w, from);
                if (method == "mouseMove") return true;
                if (method == "scroll")
                {
                    int dx = args.Number("deltaLinesX", -10, 10, 0), dy = args.Number("deltaLinesY", -10, 10, 0);
                    if (dx != 0) Send(w, Pointer(0x1000, dx * 120));
                    if (dy != 0) Send(w, Pointer(0x800, -dy * 120));
                    return true;
                }
                int count = args.Number("clickCount", 1, drag ? 1 : 2, 1), hold = args.Number("holdMs", 0, 5000, 0), button = Button(args);
                for (int n = 0; n < count; n++)
                {
                    if (Cursor.Position != from) throw new InvalidOperationException("Cursor moved.");
                    Down(w, button);
                    try
                    {
                        if (hold > 0) Thread.Sleep(hold);
                        if (drag) for (int i = 1; i <= 16; i++)
                        {
                            Move(w, new Point(from.X + (to.X - from.X) * i / 16, from.Y + (to.Y - from.Y) * i / 16));
                            Thread.Sleep(12);
                        }
                    }
                    finally { Release(button); }
                }
                return true;
            }
            finally { foreach (int code in modifiers) Release(code); }
        }
    }
}
