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

  /// The window the user would consider "the app's window".
  static func mainWindow(of app: AXUIElement) -> AXUIElement? {
    if let focused = element(app, kAXFocusedWindowAttribute) { return focused }
    if let main = element(app, kAXMainWindowAttribute) { return main }
    let windows = windows(of: app).filter {
      (string($0, kAXSubroleAttribute) ?? "") != "AXUnknown"
        && (frame($0).map { $0.width > 40 && $0.height > 40 } ?? false)
    }
    return windows.first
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

  func toImage(_ rect: CGRect) -> CGRect {
    CGRect(
      x: (rect.minX - origin.x) * scale, y: (rect.minY - origin.y) * scale,
      width: rect.width * scale, height: rect.height * scale)
  }
}

/// One observation of an app: the elements behind each `[index]`.
final class AppSnapshot {
  let id = UUID().uuidString.prefix(8).lowercased()
  let pid: pid_t
  let appName: String
  let window: AXUIElement?
  let windowFrame: CGRect?
  var elements: [AXUIElement] = []
  var mapping: ImageMapping?

  init(pid: pid_t, appName: String, window: AXUIElement?, windowFrame: CGRect?) {
    self.pid = pid
    self.appName = appName
    self.window = window
    self.windowFrame = windowFrame
  }

  func element(_ index: Int) throws -> AXUIElement {
    guard index >= 0, index < elements.count else {
      throw HelperError(
        "invalid-input",
        "element_index \(index) is not in the latest state of \(appName) (0–\(max(elements.count - 1, 0))). Call get_app_state again."
      )
    }
    return elements[index]
  }
}

/// Builds the indexed accessibility tree text the model reads.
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

  var maxNodes = 700
  var maxDepth = 45
  var deadline = Date().addingTimeInterval(3.0)

  private(set) var lines: [String] = []
  private(set) var truncated = false
  private(set) var focusedIndex: Int?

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

  private func line(_ node: Node, index: Int, element: AXUIElement, mapping: ImageMapping?)
    -> String
  {
    var text = "[\(index)] \(node.role.replacingOccurrences(of: "AX", with: ""))"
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
    if let identifier = node.identifier, node.title == nil, node.detail == nil {
      text += " #\(identifier)"
    }
    if let frame = node.frame, frame.width > 0, frame.height > 0 {
      let rect = mapping?.toImage(frame) ?? frame
      text += " @\(Int(rect.midX)),\(Int(rect.midY)) \(Int(rect.width))×\(Int(rect.height))"
    }
    let hidden: Set<String> = ["AXPress", "AXScrollToVisible", "AXCancel", "AXRaise", "AXConfirm"]
    var actions = AX.actions(element).filter { !hidden.contains($0) }
    if node.role != "AXScrollArea" { actions = actions.filter { !$0.hasPrefix("AXScroll") } }
    if !actions.isEmpty {
      text +=
        " actions=[\(actions.prefix(6).map(AX.displayName(ofAction:)).joined(separator: ","))]"
    }
    var flags: [String] = []
    if node.focused { flags.append("focused") }
    if node.selected { flags.append("selected") }
    if !node.enabled { flags.append("disabled") }
    if !flags.isEmpty { text += " {\(flags.joined(separator: ","))}" }
    return text
  }

  mutating func visit(
    _ element: AXUIElement, depth: Int, snapshot: AppSnapshot, bounds: CGRect?
  ) {
    if snapshot.elements.count >= maxNodes || Date() > deadline {
      truncated = true
      return
    }
    let node = Self.read(element)
    if let frame = node.frame, let bounds, frame.width > 0, frame.height > 0,
      !frame.intersects(bounds.insetBy(dx: -2, dy: -2))
    {
      return
    }
    var childDepth = depth
    if shouldPrint(node) {
      let index = snapshot.elements.count
      snapshot.elements.append(element)
      if node.focused { focusedIndex = index }
      lines.append(
        String(repeating: "  ", count: min(depth, 20))
          + line(node, index: index, element: element, mapping: snapshot.mapping))
      childDepth += 1
    }
    guard depth < maxDepth else { return }
    var children = AX.elements(element, kAXChildrenAttribute)
    if children.count > 150, ["AXTable", "AXOutline", "AXList", "AXBrowser"].contains(node.role) {
      let visible = AX.elements(element, kAXVisibleChildrenAttribute)
      let rows = AX.elements(element, kAXVisibleRowsAttribute)
      if !rows.isEmpty { children = rows } else if !visible.isEmpty { children = visible }
    }
    for child in children.prefix(300) {
      visit(child, depth: childDepth, snapshot: snapshot, bounds: bounds)
      if truncated { return }
    }
  }

  /// Menu bar titles with indices, so the model can open menus.
  mutating func menuBar(of app: AXUIElement, snapshot: AppSnapshot) -> String? {
    guard let bar = AX.element(app, kAXMenuBarAttribute) else { return nil }
    var items: [String] = []
    for item in AX.elements(bar, kAXChildrenAttribute).prefix(20) {
      guard let title = AX.string(item, kAXTitleAttribute), !title.isEmpty else { continue }
      let index = snapshot.elements.count
      snapshot.elements.append(item)
      items.append("[\(index)] \(title)")
    }
    return items.isEmpty ? nil : items.joined(separator: "  ")
  }
}
