using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows.Automation;
using Json = System.Collections.Generic.Dictionary<string, object>;

namespace CodexDeck.ComputerUse
{
    internal sealed partial class Desktop
    {
        sealed class Node
        {
            internal Window Window;
            internal AutomationElement Element;
            internal string Row;
        }
        sealed class Snapshot
        {
            internal readonly string Id = Guid.NewGuid().ToString("N");
            internal readonly Dictionary<string, Node> Nodes = new Dictionary<string, Node>();
            internal readonly List<string> Rows = new List<string>();
            internal int Depth, Limit;
            internal bool Details, Incomplete;
        }
        readonly Dictionary<string, Snapshot> snapshots = new Dictionary<string, Snapshot>();
        static string Clean(string value)
        {
            value = (value ?? "").Replace('\n', ' ').Replace('\r', ' ');
            return value.Length > 1024 ? value.Substring(0, 1024) + "…" : value;
        }
        static string[] Actions(AutomationElement e)
        {
            var list = new List<string>();
            if (e.Current.IsKeyboardFocusable) list.Add("focus");
            if ((bool)e.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty)) list.Add("invoke");
            if ((bool)e.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty)) list.Add("toggle");
            if ((bool)e.GetCurrentPropertyValue(AutomationElement.IsSelectionItemPatternAvailableProperty)) list.Add("select");
            if ((bool)e.GetCurrentPropertyValue(AutomationElement.IsExpandCollapsePatternAvailableProperty)) list.AddRange(new[] { "expand", "collapse" });
            if (!e.Current.IsPassword && (bool)e.GetCurrentPropertyValue(AutomationElement.IsValuePatternAvailableProperty)) list.Add("setValue");
            if (!e.Current.IsPassword && (bool)e.GetCurrentPropertyValue(AutomationElement.IsTextPatternAvailableProperty)) list.Add("selectText");
            return list.ToArray();
        }
        static object ActionSchema(string action)
        {
            if (action == "setValue" || action == "selectText") return new { type = "string" };
            if (!new[] { "invoke", "toggle", "select", "focus", "expand", "collapse" }.Contains(action)) throw new ArgumentException("Unknown action.");
            return new { type = "null" };
        }
        void Visit(Snapshot s, Window w, AutomationElement e, int depth)
        {
            Check();
            if (s.Nodes.Count >= s.Limit) { s.Incomplete = true; return; }
            try
            {
                var info = e.Current;
                string id = w.Id.Substring(0, 8) + "." + String.Join(".", e.GetRuntimeId());
                string row = new string(' ', 2 * (depth - 1)) + "[" + id + "] " + info.ControlType.ProgrammaticName.Replace("ControlType.", "") + " " + Clean(info.Name);
                object pattern;
                if (info.IsPassword) row += " [protected]";
                else if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) row += " value=" + Clean(((ValuePattern)pattern).Current.Value);
                if (!info.IsEnabled) row += " disabled";
                if (info.HasKeyboardFocus) row += " focused";
                if (s.Details) row += " id=" + Clean(info.AutomationId) + " bounds=" + info.BoundingRectangle + " actions=" + String.Join(",", Actions(e));
                s.Nodes[id] = new Node { Window = w, Element = e, Row = row };
                s.Rows.Add(row);
                if (depth >= s.Depth) return;
                var walker = TreeWalker.ControlViewWalker;
                for (var child = walker.GetFirstChild(e); child != null; child = walker.GetNextSibling(child))
                {
                    if (s.Nodes.Count >= s.Limit || s.Rows.Count >= s.Limit) { s.Incomplete = true; break; }
                    Visit(s, w, child, depth + 1);
                }
            }
            catch (ElementNotAvailableException) { s.Incomplete = true; s.Rows.Add("[Element unavailable]"); }
        }
        object Observe(string key, List<Window> list, Json args)
        {
            Snapshot previous;
            snapshots.TryGetValue(key, out previous);
            snapshots.Remove(key);
            var s = new Snapshot { Depth = args.Number("maxDepth", 1, 100, 45), Limit = args.Number("maxElements", 1, 10000, 700), Details = args.Flag("details") };
            foreach (var w in list)
            {
                w.Bounds();
                Watch(w);
                Visit(s, w, AutomationElement.FromHandle(w.Hwnd), 1);
            }
            if (s.Incomplete) s.Rows.Add("[Incomplete tree]");
            string tree = String.Join("\n", s.Rows);
            if (args.Flag("showDiff") && previous != null && !previous.Incomplete && !s.Incomplete &&
                previous.Depth == s.Depth && previous.Limit == s.Limit && previous.Details == s.Details)
            {
                var changes = new List<string>();
                foreach (var pair in previous.Nodes) if (!s.Nodes.ContainsKey(pair.Key)) changes.Add("- " + pair.Value.Row);
                foreach (var pair in s.Nodes)
                {
                    Node old;
                    if (!previous.Nodes.TryGetValue(pair.Key, out old)) changes.Add("+ " + pair.Value.Row);
                    else if (old.Row != pair.Value.Row) changes.Add("~ " + pair.Value.Row);
                }
                tree = changes.Count > 0 ? String.Join("\n", changes) : (s.Rows.SequenceEqual(previous.Rows) ? "No changes" : tree);
            }
            if (tree.Length > 2000000) throw new InvalidOperationException("Tree too large. Reduce maxElements.");
            snapshots[key] = s;
            return new { snapshotId = s.Id, tree };
        }
        Node Lookup(string key, Json args)
        {
            Snapshot s;
            Node node;
            if (!snapshots.TryGetValue(key, out s) || s.Id != args.Text("snapshotId") || !s.Nodes.TryGetValue(args.Text("elementId"), out node))
                throw new ArgumentException("Stale element. Read the accessibility tree again.");
            node.Window.Bounds();
            var root = AutomationElement.FromHandle(node.Window.Hwnd);
            var current = node.Element;
            for (int i = 0; current != null && i < 128; i++)
            {
                if (Automation.Compare(current, root)) return node;
                current = TreeWalker.RawViewWalker.GetParent(current);
            }
            throw new InvalidOperationException("Element left its window. Read the tree again.");
        }
        object Action(string key, string method, Json args)
        {
            var node = Lookup(key, args);
            var e = node.Element;
            string action = method == "performAction" ? args.Text("action") : method;
            if (action == "listActions") return Actions(e);
            if (!Actions(e).Contains(action) || !e.Current.IsEnabled) throw new InvalidOperationException("Action unavailable on this element. Check listActions().");
            PrepareInput();
            node = Lookup(key, args);
            e = node.Element;
            ValidateGrant(node.Window.App);
            if (!Actions(e).Contains(action) || !e.Current.IsEnabled) throw new InvalidOperationException("The element changed. Read the tree again.");
            Uninterrupted();
            switch (action)
            {
                case "invoke": ((InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); break;
                case "toggle": ((TogglePattern)e.GetCurrentPattern(TogglePattern.Pattern)).Toggle(); break;
                case "select": ((SelectionItemPattern)e.GetCurrentPattern(SelectionItemPattern.Pattern)).Select(); break;
                case "focus": Foreground(node.Window); e.SetFocus(); break;
                case "expand": ((ExpandCollapsePattern)e.GetCurrentPattern(ExpandCollapsePattern.Pattern)).Expand(); break;
                case "collapse": ((ExpandCollapsePattern)e.GetCurrentPattern(ExpandCollapsePattern.Pattern)).Collapse(); break;
                case "setValue": ((ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern)).SetValue(args.Text(method == "performAction" ? "argument" : "value")); break;
                case "selectText":
                    var text = (TextPattern)e.GetCurrentPattern(TextPattern.Pattern);
                    var range = text.DocumentRange.FindText(args.Text(method == "performAction" ? "argument" : "text"), false, false);
                    if (range == null) throw new ArgumentException("Text not found.");
                    range.Select();
                    break;
                default: throw new ArgumentException("Unsupported action.");
            }
            return true;
        }
    }
}
