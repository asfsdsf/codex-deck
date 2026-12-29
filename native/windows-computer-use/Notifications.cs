using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;
using Json = System.Collections.Generic.Dictionary<string, object>;

namespace CodexDeck.ComputerUse
{
    internal sealed partial class Desktop
    {
        sealed class Notice
        {
            public long sequence;
            public string kind, elementId, property, observedAt;
        }
        sealed class WindowWatch : IDisposable
        {
            readonly object gate = new object();
            readonly Queue<Notice> queue = new Queue<Notice>();
            readonly Stack<Action> unsubscribe = new Stack<Action>();
            readonly string prefix;
            long sequence;
            bool overflow, closed;
            internal bool Available;
            internal WindowWatch(Window window)
            {
                prefix = window.Id.Substring(0, 8) + ".";
                var root = AutomationElement.FromHandle(window.Hwnd);
                using (var cache = new CacheRequest { TreeScope = TreeScope.Element, AutomationElementMode = AutomationElementMode.None }.Activate())
                {
                    try
                    {
                        StructureChangedEventHandler structure = (sender, e) => Add(e.StructureChangeType.ToString(),
                            e.StructureChangeType == StructureChangeType.ChildRemoved ? e.GetRuntimeId() : Id(sender), null);
                        Automation.AddStructureChangedEventHandler(root, TreeScope.Subtree, structure);
                        unsubscribe.Push(() => Automation.RemoveStructureChangedEventHandler(root, structure));
                        AutomationPropertyChangedEventHandler property = (sender, e) => Add("PropertyChanged", Id(sender), e.Property.ProgrammaticName);
                        Automation.AddAutomationPropertyChangedEventHandler(root, TreeScope.Subtree, property,
                            AutomationElement.NameProperty, AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty,
                            AutomationElement.BoundingRectangleProperty, AutomationElement.IsOffscreenProperty, ValuePattern.ValueProperty,
                            TogglePattern.ToggleStateProperty, ExpandCollapsePattern.ExpandCollapseStateProperty, SelectionItemPattern.IsSelectedProperty);
                        unsubscribe.Push(() => Automation.RemoveAutomationPropertyChangedEventHandler(root, property));
                        AutomationEventHandler text = (sender, e) => Add(e.EventId == TextPattern.TextChangedEvent ? "TextChanged" : "TextSelectionChanged", Id(sender), null);
                        foreach (var eventId in new[] { TextPattern.TextChangedEvent, TextPattern.TextSelectionChangedEvent })
                        {
                            var id = eventId;
                            Automation.AddAutomationEventHandler(id, root, TreeScope.Subtree, text);
                            unsubscribe.Push(() => Automation.RemoveAutomationEventHandler(id, root, text));
                        }
                        Available = true;
                    }
                    catch (Exception e)
                    {
                        if (!(e is InvalidOperationException || e is ElementNotAvailableException || e is COMException)) throw;
                        Dispose();
                    }
                }
            }
            static int[] Id(object sender)
            {
                try { return ((AutomationElement)sender).GetCachedPropertyValue(AutomationElement.RuntimeIdProperty, true) as int[]; }
                catch (InvalidOperationException) { return null; }
                catch (ElementNotAvailableException) { return null; }
                catch (COMException) { return null; }
            }
            void Add(string kind, int[] id, string property)
            {
                lock (gate)
                {
                    if (closed) return;
                    if (queue.Count == 256) { queue.Dequeue(); overflow = true; }
                    queue.Enqueue(new Notice { sequence = ++sequence, kind = kind, elementId = id == null ? null : prefix + String.Join(".", id),
                        property = property, observedAt = DateTime.UtcNow.ToString("o") });
                }
            }
            internal bool Pending { get { lock (gate) return queue.Count > 0 || overflow; } }
            internal object Take()
            {
                lock (gate)
                {
                    var result = new { available = Available, events = queue.ToArray(), overflowed = overflow, lastSequence = sequence };
                    queue.Clear(); overflow = false;
                    return result;
                }
            }
            public void Dispose()
            {
                lock (gate) { closed = true; queue.Clear(); }
                while (unsubscribe.Count > 0)
                {
                    try { unsubscribe.Pop()(); }
                    catch (InvalidOperationException) { }
                    catch (ElementNotAvailableException) { }
                    catch (COMException) { }
                }
            }
        }
        readonly Dictionary<string, WindowWatch> watches = new Dictionary<string, WindowWatch>();
        WindowWatch Watch(Window window)
        {
            WindowWatch watch;
            if (!watches.TryGetValue(window.Id, out watch))
            {
                if (watches.Count >= 32) DropWatch(watches.Keys.First());
                watch = new WindowWatch(window);
                watches.Add(window.Id, watch);
            }
            return watch;
        }
        void DropWatch(string id)
        {
            WindowWatch watch;
            if (watches.TryGetValue(id, out watch)) { watches.Remove(id); watch.Dispose(); }
        }
        object Notifications(Window window, Json args)
        {
            WindowWatch watch;
            if (!watches.TryGetValue(window.Id, out watch)) throw new InvalidOperationException("Read this window's accessibility tree before collecting notifications.");
            int wait = args.Number("waitMs", 0, 10000, 0);
            long deadline = DesktopActivity.GetTickCount64() + wait;
            while (watch.Available && !watch.Pending && DesktopActivity.GetTickCount64() < deadline)
            {
                Check();
                ValidateGrant(window.App);
                window.Bounds();
                Thread.Sleep(25);
            }
            return watch.Take();
        }
    }
}
