import AppKit

extension NativeSession {
  private func checkSystemIdle() throws {
    var policy = (HelperSettings.load().idleChecks ?? IdleChecks()).systemInput
    policy.maxWaitMs = 0
    try DesktopActivity.wait(policy, check: checkActive)
  }

  private func pause(milliseconds: Double, system: Bool) throws {
    let until = ProcessInfo.processInfo.systemUptime + milliseconds / 1000
    while true {
      let remaining = until - ProcessInfo.processInfo.systemUptime
      guard remaining > 0 else { break }
      Thread.sleep(forTimeInterval: min(remaining, 0.05))
      try checkActive()
      if system { try checkSystemIdle() }
    }
  }

  private func toggle(_ id: String, _ direction: String, down: () throws -> Void, up: @escaping () -> Void) throws {
    switch direction {
    case "down" where held[id] == nil:
      try down()
      held[id] = up
    case "up" where held[id] != nil:
      held.removeValue(forKey: id)?()
    default: throw HelperError("invalid-input", "Expected a matching down/up pair for the same target.")
    }
  }

  func keyboard(_ method: NativeMethod, _ p: JSONObject, _ target: AppTarget, _ window: WindowTarget?) throws {
    let system = p.bool("useSystemInput") == true
    let pid = target.pid
    func check() throws {
      try checkActive()
      try target.checkKeyboardTarget(window, system: system)
    }
    try check()
    if system, method != .sendKeyEvent || p.string("direction") != "up" { try checkSystemIdle() }
    if method == .typeText || method == .paste {
      guard let text = p["text"] as? String, text.utf8.count <= 256 * 1024 else {
        throw HelperError("invalid-input", "Expected text up to 256 KiB.")
      }
      if method == .typeText { try Input.type(text, pid: pid, check: check) }
      else { try paste(text, format: p.string("format") ?? "text", pid: pid, check: check) }
      return
    }
    let key = try p.requireString("key")
    if method == .pressKey {
      let modifiers = p["modifiers"] as? [String] ?? []
      guard modifiers.allSatisfy({ Input.modifiers[$0.lowercased()] != nil }) else {
        throw HelperError("invalid-input", "Unknown key modifier.")
      }
      try Input.pressKey((modifiers + [key]).joined(separator: "+"), pid: pid, foreground: system)
      return
    }
    let keys: [String: CGKeyCode] = ["command": 55, "cmd": 55, "shift": 56, "option": 58, "alt": 58,
                                    "control": 59, "ctrl": 59, "fn": 63]
    let code = try keys[key.lowercased()] ?? Input.parse(key).0
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
      throw HelperError("internal", "Could not create a key event.")
    }
    try toggle("key/\(pid)/\(code)/\(system)", p.requireString("direction"),
               down: { Input.deliver(down, pid: pid, foreground: system) },
               up: { Input.deliver(up, pid: pid, foreground: system) })
  }

  private func paste(_ text: String, format: String, pid: pid_t, check: () throws -> Void) throws {
    guard ["html", "text"].contains(format) else { throw HelperError("invalid-input", "Use text or html.") }
    let board = NSPasteboard.general
    let original = board.changeCount
    var budget = 16 * 1024 * 1024
    let saved = try (board.pasteboardItems ?? []).map { item in
      let copy = NSPasteboardItem()
      for type in item.types {
        guard let data = item.data(forType: type), data.count <= budget, copy.setData(data, forType: type) else {
          throw HelperError("clipboard", "Cannot preserve the current clipboard. Use typeText instead.")
        }
        budget -= data.count
      }
      return copy
    }
    try checkActive()
    guard board.changeCount == original else { throw HelperError("clipboard", "Clipboard changed.") }
    var owned = board.clearContents()
    defer {
      if board.changeCount == owned {
        board.clearContents()
        if !saved.isEmpty { board.writeObjects(saved) }
      }
    }
    guard board.setString(text, forType: format == "html" ? .html : .string) else {
      throw HelperError("clipboard", "Could not set paste data.")
    }
    owned = board.changeCount
    try check()
    try Input.pressKey("cmd+v", pid: pid)
    Thread.sleep(forTimeInterval: 0.3)
  }

  static func point(x: Double, y: Double, relative: Bool, frame: CGRect, image: ImageMapping?, number: CGWindowID) throws -> CGPoint {
    if relative {
      guard x.rounded() == x, y.rounded() == y, (0...999).contains(x), (0...999).contains(y) else {
        throw HelperError("invalid-input", "Relative points use integer thousandths, 0 to 999.")
      }
      return CGPoint(x: frame.minX + frame.width * x / 1000, y: frame.minY + frame.height * y / 1000)
    }
    guard let image, image.windowID == number, frame.origin == image.origin,
          abs(Double(image.width) / image.scale - frame.width) < 1,
          abs(Double(image.height) / image.scale - frame.height) < 2,
          x >= 0, y >= 0, x < Double(image.width), y < Double(image.height) else {
      throw HelperError("stale", "Check the point and take a new screenshot of this window.")
    }
    return image.toScreen(x, y)
  }

  func pointer(_ method: NativeMethod, _ p: JSONObject, _ target: AppTarget, _ window: WindowTarget) throws {
    let system = p.bool("useSystemInput") == true
    let pid = target.pid
    let surface = target.surfaces.state(window)
    let buttonName = p.string("mouseButton") ?? "left"
    guard ["left", "right", "middle"].contains(buttonName) else { throw HelperError("invalid-input", "Invalid mouseButton.") }
    let button = Input.button(buttonName)
    let (down, up, dragged) = Input.mouseTypes(button)
    let key = "mouse/\(pid)/\(surface.id)/\(buttonName)/\(system)"
    let count = try p.integer("clickCount", default: 1, range: 1...2)
    let hold = try p.integer("holdMs", default: 35, range: 0...5000)
    var flags: CGEventFlags = []
    for modifier in p["modifiers"] as? [String] ?? [] {
      guard let flag = Input.modifiers[modifier.lowercased()] else { throw HelperError("invalid-input", "Unknown modifier.") }
      flags.insert(flag)
    }
    func point(_ xKey: String, _ yKey: String) throws -> CGPoint {
      guard let x = p.double(xKey), let y = p.double(yKey) else { throw HelperError("invalid-input", "Missing point.") }
      return try Self.point(x: x, y: y, relative: p.bool("relative") == true, frame: window.frame,
                            image: surface.image, number: window.number)
    }
    let start: CGPoint
    var element: AXUIElement?
    if method == .toggleMouse {
      guard let point = surface.pointer else { throw HelperError("invalid-input", "Call mouseMove first.") }
      start = point
    } else if method == .drag { start = try point("fromX", "fromY") }
    else if p["elementId"] != nil {
      element = try resolveElement(p, target, window)
      guard let frame = AX.frame(element!) else { throw HelperError("invalid-input", "No element position. Use invoke().") }
      start = CGPoint(x: frame.midX, y: frame.midY)
    } else { start = try point("x", "y") }
    guard window.frame.contains(start) else { throw HelperError("invalid-input", "Point outside the selected window.") }
    let end = method == .drag ? try point("toX", "toY") : start
    let effect: Overlay.Effect = method == .drag ? .drag(to: end) : method == .mouseMove ? .move :
      method == .scroll ? .scroll("scroll") : .click(count: count)
    Overlay.shared.show(effect, at: start, highlight: element.flatMap(AX.frame), appName: target.name, enabled: cursor)
    try checkActive()
    if system, method != .toggleMouse || p.string("direction") != "up" { try checkSystemIdle() }
    try window.validate(target, systemPoint: system ? start : nil)
    func event(_ type: CGEventType, _ point: CGPoint, _ count: Int = 1) throws -> CGEvent {
      try Input.mouse(type, at: point, button: button, windowID: window.number, flags: flags, count: count)
    }
    func send(_ event: CGEvent) { Input.deliver(event, pid: pid, foreground: system) }
    switch method {
    case .mouseMove:
      send(try event(held[key] == nil ? .mouseMoved : dragged, start))
      surface.pointer = start
    case .toggleMouse:
      let release = try event(up, start)
      try toggle(key, p.requireString("direction"), down: { send(try event(down, start)) }, up: {
        release.location = surface.pointer ?? start
        send(release)
      })
    case .click:
      if let element, !system, flags.isEmpty, count == 1, button == .left, p["holdMs"] == nil,
         AX.actions(element).contains(kAXPressAction) { try AX.perform(element, kAXPressAction); return }
      for index in 1...count {
        try checkActive()
        if system { try checkSystemIdle(); try window.validate(target, systemPoint: start) }
        let release = try event(up, start, index)
        send(try event(down, start, index))
        defer { send(release) }
        try pause(milliseconds: Double(hold), system: system)
      }
    case .drag:
      let steps = try p.integer("steps", default: 24, range: 1...240)
      let duration = try p.integer("durationMs", default: 300, range: 1...5000)
      let release = try event(up, start)
      send(try event(down, start))
      defer { send(release) }
      for step in 1...steps {
        try pause(milliseconds: Double(duration) / Double(steps), system: system)
        let t = CGFloat(step) / CGFloat(steps)
        let next = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
        try window.validate(target, systemPoint: system ? next : nil)
        send(try event(dragged, next))
        release.location = next
      }
    case .scroll:
      let dx = try p.integer("deltaLinesX", default: 0, range: -10...10)
      let dy = try p.integer("deltaLinesY", default: 0, range: -10...10)
      guard dx != 0 || dy != 0 else { throw HelperError("invalid-input", "Expected a non-zero scroll delta.") }
      try Input.scroll(at: start, dx: Int32(dx), dy: Int32(dy), pid: pid, windowID: window.number)
    default: throw HelperError("internal", "Unexpected pointer method.")
    }
  }
}
