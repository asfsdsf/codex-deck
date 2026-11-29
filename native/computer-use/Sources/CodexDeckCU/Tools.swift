import AppKit
import ApplicationServices

/// The MCP tools: their definitions (used by the stdio server) and their
/// implementation (run inside the service, which holds the permissions).
enum ToolCatalog {
  static let instructions = """
    Codex Deck Computer Use operates macOS apps on the user's Mac, usually in the background without moving the user's mouse.
    Workflow: call get_app_state for the app (it launches the app in the background if needed), read the indexed accessibility tree and the screenshot, act with element_index from the LATEST state (prefer it over x/y), then call get_app_state again to verify. x/y are pixels of the latest screenshot of that app.
    Prefer purpose-built tools, CLIs or APIs when they can do the task. Never act on payments, passwords, account security, sending messages or deleting data unless the user explicitly asked for exactly that. If a tool says the user pressed Esc, stop and ask the user before doing anything else.
    """

  private static let readOnly: JSONObject = [
    "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false,
  ]
  private static let action: JSONObject = [
    "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false,
    "openWorldHint": false,
  ]
  private static let app: JSONObject = [
    "type": "string",
    "description": "App display name, bundle identifier, full .app path, or pid:<number>.",
  ]
  private static let index: JSONObject = [
    "type": "integer", "description": "Element index from the latest get_app_state of this app.",
  ]
  private static let foreground: JSONObject = [
    "type": "boolean",
    "description":
      "Bring the app to the front and use the real mouse/keyboard. Only when background input does not work; it interrupts the user.",
  ]

  private static func tool(
    _ name: String, _ description: String, _ properties: JSONObject, required: [String],
    annotations: JSONObject
  ) -> JSONObject {
    [
      "name": name,
      "description": description,
      "inputSchema": [
        "type": "object", "properties": properties, "required": required,
        "additionalProperties": false,
      ],
      "annotations": annotations,
    ]
  }

  static let definitions: [JSONObject] = [
    tool(
      "list_apps",
      "List running apps (with bundle identifiers and pids) and other installed apps.",
      [:], required: [], annotations: readOnly),
    tool(
      "get_app_state",
      "Observe an app: its key window's accessibility tree with [index] numbers, element centres and sizes in screenshot pixels, the menu bar, and a screenshot of the window. Launches the app in the background when it is not running. Call this before acting and after each action to verify.",
      ["app": app, "include_screenshot": ["type": "boolean", "description": "Attach a screenshot of the window (default true)."]],
      required: ["app"], annotations: readOnly),
    tool(
      "click",
      "Click an element by element_index (preferred; uses its accessibility action in the background when possible) or at x/y pixels of the latest screenshot.",
      [
        "app": app, "element_index": index,
        "x": ["type": "number", "description": "Screenshot x in pixels."],
        "y": ["type": "number", "description": "Screenshot y in pixels."],
        "mouse_button": ["type": "string", "enum": ["left", "right", "middle"]],
        "click_count": ["type": "integer", "minimum": 1, "maximum": 3],
        "foreground": foreground,
      ], required: ["app"], annotations: action),
    tool(
      "type_text",
      "Type literal text into the app's focused field, or into element_index after focusing it. \\n presses Return, which may submit forms or send messages.",
      ["app": app, "text": ["type": "string"], "element_index": index, "foreground": foreground],
      required: ["app", "text"], annotations: action),
    tool(
      "press_key",
      "Press a key or combination in the app, xdotool style: \"Return\", \"Tab\", \"Escape\", \"Up\", \"cmd+a\", \"cmd+shift+t\", \"KP_0\".",
      ["app": app, "key": ["type": "string"], "foreground": foreground],
      required: ["app", "key"], annotations: action),
    tool(
      "scroll",
      "Scroll an element (element_index), a point (x/y screenshot pixels) or the window centre.",
      [
        "app": app, "direction": ["type": "string", "enum": ["up", "down", "left", "right"]],
        "element_index": index, "x": ["type": "number"], "y": ["type": "number"],
        "pages": ["type": "number", "description": "How far, in pages (default 1)."],
        "foreground": foreground,
      ], required: ["app", "direction"], annotations: action),
    tool(
      "drag",
      "Drag with the left button from one point to another (screenshot pixels).",
      [
        "app": app, "from_x": ["type": "number"], "from_y": ["type": "number"],
        "to_x": ["type": "number"], "to_y": ["type": "number"], "foreground": foreground,
      ], required: ["app", "from_x", "from_y", "to_x", "to_y"], annotations: action),
    tool(
      "set_value",
      "Set the value of a settable element (text field, slider, checkbox) directly.",
      ["app": app, "element_index": index, "value": ["type": "string"]],
      required: ["app", "element_index", "value"], annotations: action),
    tool(
      "perform_action",
      "Invoke an accessibility action an element lists in actions=[...], such as ShowMenu, Increment, Decrement, Pick.",
      ["app": app, "element_index": index, "action": ["type": "string"]],
      required: ["app", "element_index", "action"], annotations: action),
    tool(
      "select_menu_item",
      "Choose a menu bar command by its titles, for example [\"File\", \"Export as PDF…\"] or [\"View\", \"Sort By\", \"Name\"].",
      ["app": app, "path": ["type": "array", "items": ["type": "string"], "minItems": 2]],
      required: ["app", "path"], annotations: action),
    tool(
      "open_app",
      "Launch an app (in the background) or, with activate, bring it to the front.",
      ["app": app, "activate": ["type": "boolean"]], required: ["app"], annotations: action),
  ]
}

/// Runs tools inside the service. One tool at a time.
final class ToolRunner {
  private let lock = NSLock()
  private var snapshots: [pid_t: AppSnapshot] = [:]

  private var settings: HelperSettings { HelperSettings.load() }

  func run(_ name: String, _ arguments: JSONObject) throws -> JSONObject {
    lock.lock()
    defer { lock.unlock() }
    guard settings.computerUse else {
      throw HelperError(
        "disabled",
        "Computer use is switched off in Codex Deck Computer Use. Ask the user to turn on \"Computer apps\".")
    }
    if Overlay.shared.isStopped && !["list_apps"].contains(name) {
      throw HelperError(
        "stopped",
        "The user pressed Esc to stop Codex. Do not continue; ask the user what to do next.")
    }
    if name != "list_apps" { try Permissions.require(.accessibility) }
    Log.write("tool \(name)")
    switch name {
    case "list_apps": return text(listApps())
    case "get_app_state": return try getAppState(arguments)
    case "click": return try click(arguments)
    case "type_text": return try typeText(arguments)
    case "press_key": return try pressKey(arguments)
    case "scroll": return try scroll(arguments)
    case "drag": return try drag(arguments)
    case "set_value": return try setValue(arguments)
    case "perform_action": return try performAction(arguments)
    case "select_menu_item": return try selectMenuItem(arguments)
    case "open_app": return try openApp(arguments)
    default: throw HelperError("invalid-input", "Unknown tool \(name).")
    }
  }

  // MARK: Results

  private func text(_ value: String) -> JSONObject {
    ["content": [["type": "text", "text": value]]]
  }

  private var cursorEnabled: Bool { settings.showCursor }

  // MARK: Observation

  private func listApps() -> String {
    let running = Apps.regular.sorted {
      ($0.isActive ? 0 : 1, $0.localizedName ?? "") < ($1.isActive ? 0 : 1, $1.localizedName ?? "")
    }
    var lines = ["Running apps:"]
    lines += running.map { "- " + Apps.describe($0) }
    let runningPaths = Set(running.compactMap { $0.bundleURL?.path })
    let installed = Apps.installed()
      .filter { !runningPaths.contains($0.path) }
      .compactMap { url -> String? in
        guard let bundle = Bundle(url: url) else { return nil }
        let name =
          (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName")
            ?? bundle.object(forInfoDictionaryKey: "CFBundleName")) as? String
          ?? url.deletingPathExtension().lastPathComponent
        return "- \(name)" + (bundle.bundleIdentifier.map { " — \($0)" } ?? "")
      }
      .sorted()
    if !installed.isEmpty {
      lines.append("")
      lines.append("Installed, not running (get_app_state launches them in the background):")
      lines += installed.prefix(250)
    }
    return lines.joined(separator: "\n")
  }

  private func getAppState(_ arguments: JSONObject) throws -> JSONObject {
    let query = try arguments.requireString("app")
    let app = try Apps.resolve(query)
    let pid = app.processIdentifier
    let name = app.localizedName ?? query
    Overlay.shared.observing(appName: name, enabled: cursorEnabled)
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 1.5)
    let window = AX.mainWindow(of: element)
    let windowFrame = window.flatMap(AX.frame)
    let snapshot = AppSnapshot(pid: pid, appName: name, window: window, windowFrame: windowFrame)

    var shot: Capture.Shot?
    var notes: [String] = []
    let wantsImage = arguments.bool("include_screenshot") ?? true
    if wantsImage {
      if Permissions.screenRecording {
        do {
          shot = try blocking { try await Capture.captureWindow(pid: pid, near: windowFrame) }
        } catch {
          notes.append("Screenshot failed: \(error)")
        }
      } else {
        notes.append(
          "No screenshot: Screen Recording is not allowed for \(HelperInfo.displayName). Coordinates are window points.")
      }
    }
    if let shot {
      snapshot.mapping = shot.mapping
    } else if let windowFrame {
      snapshot.mapping = ImageMapping(
        origin: windowFrame.origin, scale: 1, width: Int(windowFrame.width),
        height: Int(windowFrame.height), windowID: nil)
    }

    var writer = TreeWriter()
    if let window { writer.visit(window, depth: 0, snapshot: snapshot, bounds: windowFrame) }
    let menu = writer.menuBar(of: element, snapshot: snapshot)
    snapshots[pid] = snapshot

    var lines: [String] = []
    lines.append(
      "App: \(name)\(app.bundleIdentifier.map { " (\($0))" } ?? "") pid \(pid), \(app.isActive ? "frontmost" : "in the background")"
    )
    if let window {
      let title = AX.string(window, kAXTitleAttribute) ?? ""
      if let mapping = snapshot.mapping {
        lines.append(
          "Window \"\(title)\": image \(mapping.width)×\(mapping.height) px. @x,y in the tree and x/y arguments are pixels of this image."
        )
      }
    } else {
      lines.append(
        "No window is open. Open one with select_menu_item (for example [\"File\", \"New Window\"]) or press_key cmd+n, then call get_app_state again."
      )
    }
    lines.append(
      "State \(snapshot.id): \(snapshot.elements.count) elements\(writer.truncated ? " (tree truncated; act on what is shown or scroll)" : "")."
    )
    if let focused = writer.focusedIndex { lines.append("Focused: [\(focused)]") }
    lines.append(contentsOf: notes)
    lines.append("")
    lines.append(contentsOf: writer.lines)
    if let menu {
      lines.append("")
      lines.append("Menu bar: \(menu)")
    }
    var content: [JSONObject] = [["type": "text", "text": lines.joined(separator: "\n")]]
    if let shot {
      content.append([
        "type": "image", "mimeType": "image/jpeg", "data": shot.jpeg.base64EncodedString(),
      ])
    }
    return ["content": content]
  }

  // MARK: Targets

  private struct Target {
    let app: NSRunningApplication
    let snapshot: AppSnapshot?
    var pid: pid_t { app.processIdentifier }
    var name: String { app.localizedName ?? "the app" }
  }

  private func target(_ arguments: JSONObject) throws -> Target {
    let query = try arguments.requireString("app")
    let app = try Apps.resolve(query)
    return Target(app: app, snapshot: snapshots[app.processIdentifier])
  }

  private func snapshot(_ target: Target) throws -> AppSnapshot {
    guard let snapshot = target.snapshot else {
      throw HelperError(
        "invalid-input", "Call get_app_state for \(target.name) first, then use its indices or pixels.")
    }
    return snapshot
  }

  private func point(_ arguments: JSONObject, _ target: Target, xKey: String = "x", yKey: String = "y")
    throws -> CGPoint?
  {
    guard let x = arguments.double(xKey), let y = arguments.double(yKey) else { return nil }
    guard let mapping = try snapshot(target).mapping else {
      throw HelperError("invalid-input", "The latest state of \(target.name) has no window to map pixels to.")
    }
    return mapping.toScreen(x, y)
  }

  private func label(_ element: AXUIElement) -> String {
    let node = TreeWriter.read(element)
    let role = node.role.replacingOccurrences(of: "AX", with: "")
    if let title = node.title ?? node.detail ?? node.value { return "\(role) \"\(title)\"" }
    return role
  }

  private func center(_ element: AXUIElement) -> (CGPoint, CGRect)? {
    guard let frame = AX.frame(element), frame.width > 0 || frame.height > 0 else { return nil }
    return (CGPoint(x: frame.midX, y: frame.midY), frame)
  }

  private func prepareForeground(_ target: Target, _ foreground: Bool) {
    guard foreground, !target.app.isActive else { return }
    target.app.activate()
    Thread.sleep(forTimeInterval: 0.25)
  }

  private static let pressableRoles: Set<String> = [
    "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXMenuBarItem",
    "AXMenuButton", "AXPopUpButton", "AXTab", "AXDisclosureTriangle", "AXCell", "AXRow",
    "AXImage", "AXStaticText", "AXIncrementor", "AXColorWell",
  ]

  /// The pressable element under a screen point, if any.
  private func pressable(at point: CGPoint, pid: pid_t) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &hit) == .success,
      var element = hit
    else { return nil }
    for _ in 0..<2 {
      let role = AX.string(element, kAXRoleAttribute) ?? ""
      if ["AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXTab",
        "AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle"].contains(role),
        AX.actions(element).contains(kAXPressAction)
      {
        return element
      }
      guard let parent = AX.element(element, kAXParentAttribute) else { break }
      element = parent
    }
    return nil
  }

  // MARK: Actions

  private func click(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    let button = Input.button(arguments.string("mouse_button"))
    let count = max(1, min(arguments.int("click_count") ?? 1, 3))
    let foreground = arguments.bool("foreground") ?? false
    var point: CGPoint
    var highlight: CGRect?
    var described: String

    if let index = arguments.int("element_index") {
      let element = try snapshot(target).element(index)
      described = "[\(index)] \(label(element))"
      guard let (center, frame) = center(element) else {
        if button == .left, count == 1, AX.actions(element).contains(kAXPressAction) {
          try AX.perform(element, kAXPressAction)
          return text("Pressed \(described). Call get_app_state to see the result.")
        }
        throw HelperError("invalid-input", "\(described) has no position on screen.")
      }
      point = center
      highlight = frame
      if button == .left, count == 1, !foreground, AX.actions(element).contains(kAXPressAction) {
        Overlay.shared.show(.click(count: 1), at: point, highlight: frame, appName: target.name, enabled: cursorEnabled)
        try AX.perform(element, kAXPressAction)
        return text("Pressed \(described). Call get_app_state to see the result.")
      }
    } else if let resolved = try self.point(arguments, target) {
      point = resolved
      described = "(\(Int(arguments.double("x") ?? 0)), \(Int(arguments.double("y") ?? 0)))"
      if button == .left, count == 1, !foreground, let element = pressable(at: point, pid: target.pid) {
        let frame = AX.frame(element)
        Overlay.shared.show(.click(count: 1), at: point, highlight: frame, appName: target.name, enabled: cursorEnabled)
        try AX.perform(element, kAXPressAction)
        return text("Pressed \(label(element)) at \(described). Call get_app_state to see the result.")
      }
    } else {
      throw HelperError("invalid-input", "Give element_index, or x and y.")
    }

    prepareForeground(target, foreground)
    Overlay.shared.show(.click(count: count), at: point, highlight: highlight, appName: target.name, enabled: cursorEnabled)
    Input.click(
      at: point, button: button, count: count, pid: target.pid,
      windowID: target.snapshot?.mapping?.windowID, foreground: foreground || target.app.isActive)
    let kind = count == 2 ? "Double-clicked" : count == 3 ? "Triple-clicked" : button == .right ? "Right-clicked" : "Clicked"
    return text("\(kind) \(described). Call get_app_state to see the result.")
  }

  private func focus(_ element: AXUIElement) {
    _ = try? AX.set(element, kAXFocusedAttribute, kCFBooleanTrue)
  }

  private func typeText(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    guard let value = arguments["text"] as? String else {
      throw HelperError("invalid-input", "text is required.")
    }
    let foreground = arguments.bool("foreground") ?? false
    var where_ = "the focused field"
    var point = target.snapshot?.windowFrame.map { CGPoint(x: $0.midX, y: $0.midY) }
    var frame: CGRect?
    if let index = arguments.int("element_index") {
      let element = try snapshot(target).element(index)
      focus(element)
      where_ = "[\(index)] \(label(element))"
      if let (center, box) = center(element) {
        point = center
        frame = box
      }
    } else if let focused = AX.element(AXUIElementCreateApplication(target.pid), kAXFocusedUIElementAttribute),
      let (center, box) = center(focused)
    {
      point = center
      frame = box
    }
    prepareForeground(target, foreground)
    if let point {
      Overlay.shared.show(.type, at: point, highlight: frame, appName: target.name, enabled: cursorEnabled)
    }
    try Input.type(value, pid: target.pid, foreground: foreground || target.app.isActive)
    return text("Typed \(value.count) characters into \(where_). Call get_app_state to verify.")
  }

  private func pressKey(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    let key = try arguments.requireString("key")
    let foreground = arguments.bool("foreground") ?? false
    _ = try Input.parse(key)
    prepareForeground(target, foreground)
    let focused = AX.element(AXUIElementCreateApplication(target.pid), kAXFocusedUIElementAttribute)
    if let point = focused.flatMap(center)?.0 ?? target.snapshot?.windowFrame.map({ CGPoint(x: $0.midX, y: $0.midY) }) {
      Overlay.shared.show(.key(key), at: point, appName: target.name, enabled: cursorEnabled)
    }
    try Input.pressKey(key, pid: target.pid, foreground: foreground || target.app.isActive)
    return text("Pressed \(key). Call get_app_state to see the result.")
  }

  private func scroll(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    let direction = try arguments.requireString("direction").lowercased()
    guard ["up", "down", "left", "right"].contains(direction) else {
      throw HelperError("invalid-input", "direction must be up, down, left or right.")
    }
    let pages = max(0.1, min(arguments.double("pages") ?? 1, 20))
    let foreground = arguments.bool("foreground") ?? false
    var point: CGPoint?
    var frame: CGRect?
    if let index = arguments.int("element_index") {
      let element = try snapshot(target).element(index)
      let action = "AXScroll\(direction.capitalized)ByPage"
      if AX.actions(element).contains(action) {
        if let (center, box) = center(element) {
          Overlay.shared.show(.scroll(direction), at: center, highlight: box, appName: target.name, enabled: cursorEnabled)
        }
        for _ in 0..<max(1, Int(pages.rounded())) { try AX.perform(element, action) }
        return text("Scrolled [\(index)] \(direction) \(max(1, Int(pages.rounded()))) page(s).")
      }
      if let (center, box) = center(element) {
        point = center
        frame = box
      }
    }
    if point == nil { point = try self.point(arguments, target) }
    if point == nil, let window = target.snapshot?.windowFrame {
      point = CGPoint(x: window.midX, y: window.midY)
      frame = window
    }
    guard let point else { throw HelperError("invalid-input", "Call get_app_state first.") }
    let span = (frame?.height ?? 600) * 0.8 * CGFloat(pages)
    let amount = Int32(max(40, min(span, 8000)))
    let (dx, dy): (Int32, Int32) = {
      switch direction {
      case "up": return (0, amount)
      case "down": return (0, -amount)
      case "left": return (amount, 0)
      default: return (-amount, 0)
      }
    }()
    prepareForeground(target, foreground)
    Overlay.shared.show(.scroll(direction), at: point, appName: target.name, enabled: cursorEnabled)
    Input.scroll(
      at: point, dx: dx, dy: dy, pid: target.pid, windowID: target.snapshot?.mapping?.windowID,
      foreground: foreground || target.app.isActive)
    return text("Scrolled \(direction). Call get_app_state to see the result.")
  }

  private func drag(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    guard let start = try point(arguments, target, xKey: "from_x", yKey: "from_y"),
      let end = try point(arguments, target, xKey: "to_x", yKey: "to_y")
    else { throw HelperError("invalid-input", "from_x, from_y, to_x and to_y are required.") }
    let foreground = arguments.bool("foreground") ?? false
    prepareForeground(target, foreground)
    Overlay.shared.show(.drag(to: end), at: start, appName: target.name, enabled: cursorEnabled)
    Input.drag(
      from: start, to: end, pid: target.pid, windowID: target.snapshot?.mapping?.windowID,
      foreground: foreground || target.app.isActive)
    return text("Dragged. Call get_app_state to see the result.")
  }

  private func setValue(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    guard let index = arguments.int("element_index") else {
      throw HelperError("invalid-input", "element_index is required.")
    }
    guard let value = arguments["value"] as? String else {
      throw HelperError("invalid-input", "value is required.")
    }
    let element = try snapshot(target).element(index)
    guard AX.isSettable(element, kAXValueAttribute) else {
      throw HelperError(
        "invalid-input", "[\(index)] \(label(element)) is not settable; click it and use type_text.")
    }
    if let (center, frame) = center(element) {
      Overlay.shared.show(.type, at: center, highlight: frame, appName: target.name, enabled: cursorEnabled)
    }
    let current = AX.copy(element, kAXValueAttribute)
    if current is NSNumber, let number = Double(value) {
      try AX.set(element, kAXValueAttribute, NSNumber(value: number))
    } else {
      try AX.set(element, kAXValueAttribute, value as CFString)
    }
    return text("Set [\(index)] \(label(element)). Call get_app_state to verify.")
  }

  private func performAction(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    guard let index = arguments.int("element_index") else {
      throw HelperError("invalid-input", "element_index is required.")
    }
    let wanted = try arguments.requireString("action").trimmingCharacters(in: .whitespaces)
    let element = try snapshot(target).element(index)
    let available = AX.actions(element)
    // Accept "ShowMenu", "AXShowMenu" or a custom action's name ("Copy").
    let match = available.first {
      $0 == wanted || $0 == "AX" + wanted
        || AX.displayName(ofAction: $0).caseInsensitiveCompare(wanted) == .orderedSame
    }
    guard let action = match else {
      throw HelperError(
        "invalid-input",
        "[\(index)] \(label(element)) does not offer \(wanted). It offers: \(available.map(AX.displayName(ofAction:)).joined(separator: ", ")).")
    }
    if let (center, frame) = center(element) {
      Overlay.shared.show(.click(count: 1), at: center, highlight: frame, appName: target.name, enabled: cursorEnabled)
    }
    try AX.perform(element, action)
    return text("Performed \(AX.displayName(ofAction: action)) on [\(index)] \(label(element)).")
  }

  private func title(_ element: AXUIElement) -> String {
    (AX.string(element, kAXTitleAttribute) ?? "").trimmingCharacters(in: .whitespaces)
  }

  private func matchesTitle(_ title: String, _ wanted: String) -> Bool {
    func normalize(_ text: String) -> String {
      text.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "")
        .trimmingCharacters(in: .whitespaces)
    }
    return normalize(title) == normalize(wanted)
  }

  private func selectMenuItem(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    guard let path = arguments["path"] as? [String], path.count >= 2 else {
      throw HelperError("invalid-input", "path needs at least a menu and an item.")
    }
    let app = AXUIElementCreateApplication(target.pid)
    guard let bar = AX.element(app, kAXMenuBarAttribute) else {
      throw HelperError("not-found", "\(target.name) has no menu bar.")
    }
    var level = AX.elements(bar, kAXChildrenAttribute)
    var item: AXUIElement?
    for (depth, wanted) in path.enumerated() {
      guard let found = level.first(where: { matchesTitle(title($0), wanted) }) else {
        let options = level.map(title).filter { !$0.isEmpty }.prefix(40).joined(separator: ", ")
        throw HelperError(
          "not-found", "No menu item \"\(wanted)\" at level \(depth + 1). Options: \(options)")
      }
      item = found
      if depth < path.count - 1 {
        let menus = AX.elements(found, kAXChildrenAttribute)
        level = menus.flatMap { AX.elements($0, kAXChildrenAttribute) }
      }
    }
    guard let item else { throw HelperError("not-found", "Menu item not found.") }
    if (AX.copy(item, kAXEnabledAttribute) as? Bool) == false {
      throw HelperError("conflict", "\"\(path.joined(separator: " → "))\" is disabled right now.")
    }
    Overlay.shared.observing(appName: target.name, enabled: cursorEnabled)
    try AX.perform(item, kAXPressAction)
    return text("Chose \(path.joined(separator: " → ")). Call get_app_state to see the result.")
  }

  private func openApp(_ arguments: JSONObject) throws -> JSONObject {
    let target = try target(arguments)
    if arguments.bool("activate") == true {
      target.app.activate()
      return text("Brought \(target.name) to the front.")
    }
    return text("\(target.name) is running (pid \(target.pid)).")
  }

  // MARK: Check

  /// A read-only end-to-end check for the settings page.
  func check() -> JSONObject {
    var items: [JSONObject] = []
    func add(_ id: String, _ label: String, _ ok: Bool, _ detail: String? = nil) {
      var item: JSONObject = ["id": id, "label": label, "ok": ok]
      if let detail { item["detail"] = detail }
      items.append(item)
    }
    add("accessibility", "Accessibility permission", Permissions.accessibility)
    add("screen_recording", "Screen Recording permission", Permissions.screenRecording)
    if Permissions.accessibility, let finder = Apps.running("com.apple.finder") {
      let element = AXUIElementCreateApplication(finder.processIdentifier)
      let menu = AX.element(element, kAXMenuBarAttribute)
      add("ax_read", "Read an app's accessibility tree", menu != nil)
    } else {
      add("ax_read", "Read an app's accessibility tree", false, "Needs Accessibility")
    }
    if Permissions.screenRecording {
      do {
        let content = try blocking { try await Capture.shareable() }
        add("capture", "List windows for screenshots", !content.displays.isEmpty)
      } catch {
        add("capture", "List windows for screenshots", false, "\(error)")
      }
    } else {
      add("capture", "List windows for screenshots", false, "Needs Screen Recording")
    }
    let ok = items.allSatisfy { $0["ok"] as? Bool == true }
    return [
      "ok": ok, "items": items,
      "message": ok ? "Computer use is ready." : "Some checks failed; see the items.",
    ]
  }
}
