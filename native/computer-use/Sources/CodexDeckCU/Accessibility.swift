import AppKit
import ApplicationServices

/// Thin helpers over the AXUIElement C API.
enum AX {
  static func copy(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    return error == .success ? value : nil
  }

  static func string(_ element: AXUIElement, _ attribute: String) -> String? {
    copy(element, attribute) as? String
  }

  static func element(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
    guard let value = copy(element, attribute),
      CFGetTypeID(value) == AXUIElementGetTypeID()
    else { return nil }
    return (value as! AXUIElement)
  }

  static func elements(_ element: AXUIElement, _ attribute: String) -> [AXUIElement] {
    guard let value = copy(element, attribute) as? [AnyObject] else { return [] }
    return value.compactMap {
      CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil
    }
  }

  static func point(_ value: CFTypeRef?) -> CGPoint? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point : nil
  }

  static func size(_ value: CFTypeRef?) -> CGSize? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var size = CGSize.zero
    return AXValueGetValue(value as! AXValue, .cgSize, &size) ? size : nil
  }

  /// Frame in global screen points, origin at the top left of the main display.
  static func frame(_ element: AXUIElement) -> CGRect? {
    guard let origin = point(copy(element, kAXPositionAttribute)),
      let size = size(copy(element, kAXSizeAttribute))
    else { return nil }
    return CGRect(origin: origin, size: size)
  }

  static func actions(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(element, &names) == .success,
      let list = names as? [String]
    else { return [] }
    return list
  }

  /// A readable name for an action; custom actions arrive as
  /// "Name:Copy\nTarget:0x0\nSelector:(null)".
  static func displayName(ofAction action: String) -> String {
    if action.hasPrefix("Name:") {
      let name = action.dropFirst(5).split(separator: "\n", maxSplits: 1).first ?? ""
      return String(name).trimmingCharacters(in: .whitespaces)
    }
    return action.replacingOccurrences(of: "AX", with: "")
  }

  static func isSettable(_ element: AXUIElement, _ attribute: String) -> Bool {
    var settable: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) == .success
      && settable.boolValue
  }

  /// Accessibility requests to this helper's own windows are answered inside
  /// this process, on the calling thread. SwiftUI runs a button's action from
  /// there and traps unless that is the main thread, so changes aimed at the
  /// helper itself go through the main thread.
  private static func changing<T>(_ element: AXUIElement, _ work: () -> T) -> T {
    pid(element) == getpid() ? onMain(work) : work()
  }

  static func perform(_ element: AXUIElement, _ action: String) throws {
    let error = changing(element) { AXUIElementPerformAction(element, action as CFString) }
    guard error == .success else {
      throw HelperError("upstream", "The app refused \(action) (AXError \(error.rawValue)).")
    }
  }

  static func set(_ element: AXUIElement, _ attribute: String, _ value: CFTypeRef) throws {
    let error = changing(element) {
      AXUIElementSetAttributeValue(element, attribute as CFString, value)
    }
    guard error == .success else {
      throw HelperError(
        "upstream", "The app refused to set \(attribute) (AXError \(error.rawValue)).")
    }
  }

  static func windows(of app: AXUIElement) -> [AXUIElement] {
    elements(app, kAXWindowsAttribute)
  }

  static func pid(_ element: AXUIElement) -> pid_t? {
    var pid: pid_t = 0
    return AXUIElementGetPid(element, &pid) == .success ? pid : nil
  }

  /// Enables accessibility trees in Electron/Chromium apps without toggling
  /// system-wide VoiceOver behaviors.
  static func enableManualAccessibility(_ app: AXUIElement) {
    _ = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  }

  /// Finds the app's unique enabled standard Paste menu item (Command+V with
  /// no extra modifiers) so background pastes can invoke it through AX instead
  /// of relying on a synthetic Cmd+V key event.
  static func findPasteMenuItem(
    of app: AXUIElement, pid targetPid: pid_t, maxNodes: Int = 500, maxDepth: Int = 6
  ) -> AXUIElement? {
    guard let bar = element(app, kAXMenuBarAttribute) else { return nil }
    var queue: [(AXUIElement, Int)] = [(bar, 0)]
    var seen = Set<ElementIdentity>()
    var found: AXUIElement?
    while !queue.isEmpty {
      let (node, depth) = queue.removeFirst()
      guard seen.count < maxNodes, depth <= maxDepth else { return nil }
      guard seen.insert(ElementIdentity(element: node)).inserted else { continue }
      if string(node, kAXRoleAttribute) == "AXMenuItem",
        string(node, "AXMenuItemCmdChar")?.lowercased() == "v",
        let modifiers = copy(node, "AXMenuItemCmdModifiers") as? NSNumber,
        modifiers.intValue == 0,
        (copy(node, kAXEnabledAttribute) as? Bool) != false,
        pid(node) == targetPid,
        actions(node).contains(kAXPressAction)
      {
        if found != nil { return nil }  // ambiguous
        found = node
      }
      if depth < maxDepth {
        for child in elements(node, kAXChildrenAttribute) {
          queue.append((child, depth + 1))
        }
      }
    }
    return found
  }

  /// Display text for an AX value of any type.
  static func describeValue(_ value: CFTypeRef?) -> String? {
    guard let value else { return nil }
    if let text = value as? String { return text }
    if let number = value as? NSNumber { return number.stringValue }
    if let url = value as? URL { return url.absoluteString }
    if CFGetTypeID(value) == AXValueGetTypeID() {
      let axValue = value as! AXValue
      switch AXValueGetType(axValue) {
      case .cgPoint:
        var point = CGPoint.zero
        AXValueGetValue(axValue, .cgPoint, &point)
        return "\(Int(point.x)),\(Int(point.y))"
      case .cfRange:
        var range = CFRange()
        AXValueGetValue(axValue, .cfRange, &range)
        return "range \(range.location)+\(range.length)"
      default: return nil
      }
    }
    return nil
  }
}

/// Maps between screenshot pixels and screen points for one capture.
struct ImageMapping {
  /// Top-left of the captured area in global screen points.
  var origin: CGPoint
  /// Screenshot pixels per screen point.
  var scale: CGFloat
  var width: Int
  var height: Int
  var windowID: CGWindowID?

  func toScreen(_ x: Double, _ y: Double) -> CGPoint {
    CGPoint(x: origin.x + CGFloat(x) / scale, y: origin.y + CGFloat(y) / scale)
  }
}

struct TreeWriter {
  static let containerRoles: Set<String> = [
    "AXGroup", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXUnknown", "AXMatte",
    "AXGrowArea", "AXRuler", "AXRulerMarker", "AXSplitter",
  ]
  static let keepRoles: Set<String> = [
    "AXButton", "AXLink", "AXTextField", "AXTextArea", "AXSearchField", "AXCheckBox",
    "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXComboBox", "AXSlider", "AXTabGroup",
    "AXTab", "AXMenuItem", "AXMenuBarItem", "AXDisclosureTriangle", "AXIncrementor",
    "AXScrollArea", "AXTable", "AXOutline", "AXList", "AXRow", "AXCell", "AXWebArea",
    "AXToolbar", "AXSheet", "AXDialog", "AXWindow", "AXColorWell", "AXDateField",
    "AXSegmentedControl", "AXStepper", "AXHeading", "AXStaticText", "AXImage",
    "AXProgressIndicator", "AXValueIndicator", "AXLevelIndicator", "AXBrowser", "AXCollection",
  ]
  static let attributes: [String] = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
    kAXValueAttribute, kAXIdentifierAttribute, kAXEnabledAttribute, kAXFocusedAttribute,
    kAXSelectedAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXHelpAttribute,
    kAXPlaceholderValueAttribute,
  ]

  let snapshot: AppSnapshot
  let previous: AppSnapshot?
  var deadline = Date().addingTimeInterval(3.0)
  private var visited = Set<ElementIdentity>()

  init(snapshot: AppSnapshot, previous: AppSnapshot?) {
    self.snapshot = snapshot
    self.previous = previous
  }

  struct Node {
    var role = ""
    var subrole: String?
    var title: String?
    var detail: String?
    var value: String?
    var identifier: String?
    var placeholder: String?
    var enabled = true
    var focused = false
    var selected = false
    var frame: CGRect?
  }

  private static func clip(_ text: String?, _ limit: Int = 160) -> String? {
    guard var text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
      return nil
    }
    text = text.replacingOccurrences(of: "\n", with: "⏎ ")
    if text.count > limit { text = String(text.prefix(limit)) + "…" }
    return text
  }

  static func read(_ element: AXUIElement) -> Node {
    var values: CFArray?
    var node = Node()
    let error = AXUIElementCopyMultipleAttributeValues(
      element, attributes as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values)
    guard error == .success, let list = values as? [AnyObject], list.count == attributes.count
    else { return node }
    func item(_ index: Int) -> CFTypeRef? {
      let value = list[index]
      if CFGetTypeID(value) == AXValueGetTypeID(),
        AXValueGetType(value as! AXValue) == .axError
      {
        return nil
      }
      return value
    }
    node.role = (item(0) as? String) ?? ""
    node.subrole = item(1) as? String
    node.title = clip(item(2) as? String)
    node.detail = clip(item(3) as? String)
    node.value = clip(AX.describeValue(item(4)), node.role == "AXStaticText" ? 400 : 160)
    node.identifier = clip(item(5) as? String, 60)
    node.enabled = (item(6) as? Bool) ?? true
    node.focused = (item(7) as? Bool) ?? false
    node.selected = (item(8) as? Bool) ?? false
    if let origin = AX.point(item(9)), let size = AX.size(item(10)) {
      node.frame = CGRect(origin: origin, size: size)
    }
    if node.detail == nil { node.detail = clip(item(11) as? String) }
    node.placeholder = clip(item(12) as? String, 60)
    return node
  }

  private func shouldPrint(_ node: Node) -> Bool {
    if node.role.isEmpty || node.role == "AXUnknown" { return false }
    let labelled = node.title != nil || node.detail != nil || node.value != nil
    if Self.containerRoles.contains(node.role) { return labelled && node.role != "AXSplitter" }
    if node.role == "AXImage" { return node.title != nil || node.detail != nil }
    if node.role == "AXStaticText" { return node.value != nil || node.title != nil }
    return Self.keepRoles.contains(node.role) || labelled
  }

  private func line(_ node: Node, element: AXUIElement)
    -> String
  {
    var text = node.role.replacingOccurrences(of: "AX", with: "")
    if let subrole = node.subrole, !subrole.isEmpty, subrole != "AXUnknown",
      !["AXStandardWindow", "AXTextField"].contains(subrole)
    {
      text += "(\(subrole.replacingOccurrences(of: "AX", with: "")))"
    }
    if let title = node.title { text += " \"\(title)\"" }
    if let detail = node.detail, detail != node.title { text += " (\(detail))" }
    if let value = node.value, value != node.title {
      text += node.role == "AXStaticText" && node.title == nil ? " \"\(value)\"" : " = \"\(value)\""
    }
    if node.value == nil, let placeholder = node.placeholder { text += " placeholder=\"\(placeholder)\"" }
    if let identifier = node.identifier, snapshot.options.details || (node.title == nil && node.detail == nil) {
      text += " #\(identifier)"
    }
    if snapshot.options.details {
      if let frame = node.frame {
        text += " globalBounds=\(frame.debugDescription)"
      }
      let actions = ElementActions.names(element)
      if !actions.isEmpty { text += " actions=[\(actions.joined(separator: ","))]" }
    }
    var flags: [String] = []
    if node.focused { flags.append("focused") }
    if node.selected { flags.append("selected") }
    if !node.enabled { flags.append("disabled") }
    if !flags.isEmpty { text += " {\(flags.joined(separator: ","))}" }
    return text
  }

  mutating func visit(_ element: AXUIElement, depth: Int = 0, parent: String? = nil,
                      indent: Int = 0, bounds: CGRect? = nil, menu: Bool = false) {
    guard depth < snapshot.options.maxDepth else { return }
    if visited.count >= snapshot.options.maxElements || Date() > deadline {
      snapshot.truncated = true
      return
    }
    guard visited.insert(ElementIdentity(element: element)).inserted else { return }
    let node = Self.read(element)
    if let frame = node.frame, let bounds, frame.width > 0, frame.height > 0,
      !frame.intersects(bounds.insetBy(dx: -2, dy: -2)) { return }
    var childParent = parent, childIndent = indent
    if shouldPrint(node) {
      childParent = snapshot.append(element, body: line(node, element: element), parent: parent,
                                    depth: indent, previous: previous)
      childIndent += 1
    }
    guard depth + 1 < snapshot.options.maxDepth, !menu || snapshot.options.includeMenus else { return }
    var children = AX.elements(element, kAXChildrenAttribute)
    if children.count > 150, ["AXTable", "AXOutline", "AXList", "AXBrowser"].contains(node.role) {
      let visible = AX.elements(element, kAXVisibleChildrenAttribute)
      let rows = AX.elements(element, kAXVisibleRowsAttribute)
      if !rows.isEmpty { children = rows } else if !visible.isEmpty { children = visible }
    }
    for child in children {
      visit(child, depth: depth + 1, parent: childParent, indent: childIndent, bounds: bounds, menu: menu)
      if snapshot.truncated { return }
    }
  }

  mutating func menuBar(of app: AXUIElement) {
    guard !snapshot.truncated, let bar = AX.element(app, kAXMenuBarAttribute) else { return }
    for item in AX.elements(bar, kAXChildrenAttribute) {
      visit(item, menu: true)
      if snapshot.truncated { return }
    }
  }
}
