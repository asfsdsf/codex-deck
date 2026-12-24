import AppKit

/// Supplies paste data lazily so the helper can restore the user's clipboard as
/// soon as the target app consumes the paste instead of holding a hardcoded sleep.
private final class PasteDataProvider: NSObject, NSPasteboardItemDataProvider {
  enum State { case pending, supplied, failed, closed }

  private let data: Data
  private let type: NSPasteboard.PasteboardType
  private let condition = NSCondition()
  private var state: State = .pending
  private var suppliedBeforeDispatch = false
  private var dispatched = false

  init(data: Data, type: NSPasteboard.PasteboardType) {
    self.data = data
    self.type = type
  }

  func markDispatched() {
    condition.lock()
    dispatched = true
    condition.unlock()
  }

  func close() {
    condition.lock()
    if state == .pending { state = .closed }
    condition.broadcast()
    condition.unlock()
  }

  func pasteboard(
    _ pasteboard: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType
  ) {
    condition.lock()
    defer {
      condition.broadcast()
      condition.unlock()
    }
    guard state == .pending else { return }
    let ok = type == self.type && item.setData(data, forType: type)
    if ok {
      state = .supplied
      if !dispatched { suppliedBeforeDispatch = true }
    } else {
      state = .failed
    }
  }

  func wait(timeout: TimeInterval, check: () throws -> Void) throws -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while true {
      try check()
      condition.lock()
      let current = state
      let early = suppliedBeforeDispatch
      if current == .pending {
        let now = Date()
        if now >= deadline {
          state = .closed
          condition.unlock()
          return false
        }
        if Thread.isMainThread {
          condition.unlock()
          RunLoop.current.run(mode: .default, before: min(deadline, now.addingTimeInterval(0.025)))
        } else {
          condition.wait(until: min(deadline, now.addingTimeInterval(0.025)))
          condition.unlock()
        }
        continue
      }
      condition.unlock()
      switch current {
      case .supplied:
        // If a clipboard manager ignored TransientType and read before Paste
        // was dispatched, keep the bytes briefly so the target app reads them.
        if early { Thread.sleep(forTimeInterval: 0.12) }
        return true
      case .failed:
        throw HelperError("clipboard", "Could not supply paste data.")
      case .closed, .pending:
        return false
      }
    }
  }
}

/// Manages temporary clipboard replacement with ownership verification,
/// `org.nspasteboard.TransientType` marking (so clipboard managers skip it),
/// and immediate restoration after consumption.
final class ClipboardPaste {
  static let shared = ClipboardPaste()
  static let ownerType = NSPasteboard.PasteboardType("dev.codexdeck.computer-use.clipboard-owner")
  static let transientType = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")

  private struct SavedItem {
    let entries: [(NSPasteboard.PasteboardType, Data)]
  }

  private let pasteboard: NSPasteboard

  init(pasteboard: NSPasteboard = .general) {
    self.pasteboard = pasteboard
  }

  func perform(
    text: String,
    format: String,
    timeout: TimeInterval = 0.6,
    checkBeforeDispatch: () throws -> Void,
    checkWhileWaiting: () throws -> Void,
    dispatch: () throws -> Void
  ) throws {
    guard ["html", "text"].contains(format) else {
      throw HelperError("invalid-input", "Use text or html.")
    }
    let pasteType: NSPasteboard.PasteboardType = format == "html" ? .html : .string
    let payload = Data(text.utf8)
    let (originalCount, saved): (Int, [SavedItem]) = try onMain {
      let count = self.pasteboard.changeCount
      var budget = 16 * 1024 * 1024
      let items: [SavedItem] = try (self.pasteboard.pasteboardItems ?? []).map { item in
        var entries: [(NSPasteboard.PasteboardType, Data)] = []
        for type in item.types {
          guard let data = item.data(forType: type), data.count <= budget else {
            throw HelperError("clipboard", "Cannot preserve the current clipboard. Use typeText instead.")
          }
          budget -= data.count
          entries.append((type, data))
        }
        return SavedItem(entries: entries)
      }
      return (count, items)
    }
    try checkBeforeDispatch()

    let ownerToken = Data(UUID().uuidString.utf8)
    let provider = PasteDataProvider(data: payload, type: pasteType)
    let ownedCount: Int = try onMain {
      guard self.pasteboard.changeCount == originalCount else {
        throw HelperError("clipboard", "Clipboard changed.")
      }
      let item = NSPasteboardItem()
      guard item.setDataProvider(provider, forTypes: [pasteType]),
        item.setData(ownerToken, forType: Self.ownerType),
        item.setData(Data(), forType: Self.transientType)
      else {
        throw HelperError("clipboard", "Could not prepare paste data.")
      }
      self.pasteboard.clearContents()
      guard self.pasteboard.writeObjects([item]) else {
        self.restore(saved)
        throw HelperError("clipboard", "Could not set paste data.")
      }
      return self.pasteboard.changeCount
    }

    let stillOwned: () -> Bool = {
      onMain {
        self.pasteboard.changeCount == ownedCount
          && self.pasteboard.data(forType: Self.ownerType) == ownerToken
      }
    }

    defer {
      provider.close()
      onMain {
        if self.pasteboard.changeCount == ownedCount
          && self.pasteboard.data(forType: Self.ownerType) == ownerToken
        {
          self.restore(saved)
        }
      }
    }

    try checkBeforeDispatch()
    guard stillOwned() else { throw HelperError("clipboard", "Clipboard changed before paste.") }
    provider.markDispatched()
    try dispatch()
    let consumed = try provider.wait(timeout: timeout) {
      try checkWhileWaiting()
      guard stillOwned() else { throw HelperError("clipboard", "Clipboard changed during paste.") }
    }
    if !consumed {
      throw HelperError(
        "clipboard",
        "Paste was dispatched, but the app did not read the clipboard. Check the focused text input and observe before retrying."
      )
    }
  }

  private func restore(_ saved: [SavedItem]) {
    pasteboard.clearContents()
    guard !saved.isEmpty else { return }
    let restored: [NSPasteboardItem] = saved.map { original in
      let item = NSPasteboardItem()
      for (type, data) in original.entries {
        _ = item.setData(data, forType: type)
      }
      return item
    }
    _ = pasteboard.writeObjects(restored)
  }
}

extension NativeSession {
  private func waitSystemIdle() throws {
    let policy = (HelperSettings.load().idleChecks ?? IdleChecks()).systemInput
    try DesktopActivity.wait(policy, check: checkActive)
  }

  private func pause(milliseconds: Double) throws {
    let until = ProcessInfo.processInfo.systemUptime + milliseconds / 1000
    while true {
      let remaining = until - ProcessInfo.processInfo.systemUptime
      guard remaining > 0 else { break }
      Thread.sleep(forTimeInterval: min(remaining, 0.05))
      try checkActive()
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

  func keyboard(
    _ method: NativeMethod, _ p: JSONObject, _ target: AppTarget, _ window: WindowTarget?,
    _ windows: [WindowTarget]
  ) throws {
    let system = p.bool("useSystemInput") == true
    let isRelease = method == .sendKeyEvent && p.string("direction") == "up"
    let pid = target.pid
    func check() throws {
      try checkActive()
      if !isRelease {
        try target.checkKeyboardTarget(window, among: windows, system: system)
      }
    }
    try check()
    if system && !isRelease { try waitSystemIdle() }
    let baseFlags = heldKeyFlags(pid: pid, system: system)
    let ownedKeys = system ? heldSystemKeys() : []
    if method == .typeText || method == .paste {
      guard let text = p["text"] as? String, text.utf8.count <= 256 * 1024 else {
        throw HelperError("invalid-input", "Expected text up to 256 KiB.")
      }
      if method == .typeText {
        try Input.type(text, pid: pid, foreground: system, baseFlags: baseFlags, check: check)
      } else {
        let menuItem = AX.findPasteMenuItem(of: target.root, pid: pid)
        try ClipboardPaste.shared.perform(
          text: text,
          format: p.string("format") ?? "text",
          checkBeforeDispatch: check,
          checkWhileWaiting: checkActive
        ) {
          if let menuItem {
            try AX.perform(menuItem, kAXPressAction)
          } else {
            try Input.pressKey("cmd+v", pid: pid, foreground: false, check: check)
          }
        }
      }
      return
    }
    let key = try p.requireString("key")
    if method == .pressKey {
      let modifiers = p["modifiers"] as? [String] ?? []
      guard modifiers.allSatisfy({ Input.modifiers[$0.lowercased()] != nil }) else {
        throw HelperError("invalid-input", "Unknown key modifier.")
      }
      try Input.pressKey(
        (modifiers + [key]).joined(separator: "+"), pid: pid, foreground: system,
        baseFlags: baseFlags, ownedKeys: ownedKeys, check: check)
      return
    }
    let code = try Input.modifierKeys[key.lowercased()]?.code ?? Input.parse(key).0
    let direction = try p.requireString("direction")
    if system && direction == "down" {
      try Input.requireReleasedKeys([code], except: ownedKeys)
    }
    let source = Input.eventSource(foreground: system)
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else {
      throw HelperError("internal", "Could not create a key event.")
    }
    let flag = Input.modifierFlag(for: code) ?? []
    let currentFlags = system ? CGEventSource.flagsState(.combinedSessionState) : baseFlags
    down.flags = currentFlags.union(flag)
    up.flags = currentFlags.subtracting(flag)
    let keyID = "key/\(pid)/\(code)/\(system)"
    try toggle(
      keyID, direction,
      down: {
        Input.deliver(down, pid: pid, foreground: system)
        self.heldKeys[keyID] = HeldKey(pid: pid, code: code, flag: flag, system: system)
      },
      up: {
        self.heldKeys.removeValue(forKey: keyID)
        Input.deliver(up, pid: pid, foreground: system)
      })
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
    let isRelease = method == .toggleMouse && p.string("direction") == "up"
    let pid = target.pid
    let surface = target.surfaces.state(window)
    let buttonName = p.string("mouseButton") ?? "left"
    guard ["left", "right", "middle"].contains(buttonName) else { throw HelperError("invalid-input", "Invalid mouseButton.") }
    let button = Input.button(buttonName)
    let (down, up, dragged) = Input.mouseTypes(button)
    let key = "mouse/\(pid)/\(surface.id)/\(buttonName)/\(system)"
    let count = try p.integer("clickCount", default: 1, range: 1...2)
    let hold = try p.integer("holdMs", default: 35, range: 0...5000)
    let modifierNames = p["modifiers"] as? [String] ?? []
    var flags: CGEventFlags = []
    for modifier in modifierNames {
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
    if method == .drag {
      guard window.frame.contains(end) else { throw HelperError("invalid-input", "Drag target outside the selected window.") }
    }

    // For system input, check idle and button state before flashing the overlay
    // so we do not distract the user when the desktop is busy.
    if system && !isRelease {
      try waitSystemIdle()
      if method != .mouseMove {
        try Input.requireReleasedButtons(except: heldSystemButtons())
      }
      try window.validate(target, systemPoint: start)
    }

    let effect: Overlay.Effect = method == .drag ? .drag(to: end) : method == .mouseMove ? .move :
      method == .scroll ? .scroll("scroll") : .click(count: count)
    Overlay.shared.show(
      effect, at: start, highlight: element.flatMap(AX.frame), appName: target.name,
      targetPid: target.pid, systemInput: system, enabled: cursor)
    try checkActive()
    if system && !isRelease {
      try waitSystemIdle()
      if method != .mouseMove {
        try Input.requireReleasedButtons(except: heldSystemButtons())
      }
    }
    if !isRelease {
      try window.validate(target, systemPoint: system ? start : nil)
    }
    let group = Input.clickGroup()
    func event(
      _ type: CGEventType, _ point: CGPoint, _ count: Int = 1, subtype: Int64 = 3, number: Int64? = nil
    ) throws -> CGEvent {
      let eventFlags = system ? flags.union(CGEventSource.flagsState(.combinedSessionState)) : flags
      return try Input.mouse(
        type, at: point, local: window.localPoint(point), button: button, pid: pid,
        windowID: window.number, flags: eventFlags, count: count, group: group, subtype: subtype,
        number: number, foreground: system)
    }
    func send(_ event: CGEvent) { Input.deliver(event, pid: pid, foreground: system) }
    switch method {
    case .mouseMove:
      send(try event(held[key] == nil ? .mouseMoved : dragged, start, 0))
      surface.pointer = start
    case .toggleMouse:
      let direction = try p.requireString("direction")
      try toggle(
        key, direction,
        down: {
          send(try event(down, start, 1))
          self.heldButtons[key] = HeldButton(button: button, system: system)
        },
        up: {
          self.heldButtons.removeValue(forKey: key)
          let latest = surface.pointer ?? start
          if let release = try? event(up, latest, 1) {
            send(release)
          }
        })
    case .click:
      if let element, !system, flags.isEmpty, count == 1, button == .left, p["holdMs"] == nil,
         AX.actions(element).contains(kAXPressAction) { try AX.perform(element, kAXPressAction); return }
      var releaseMods: (() -> Void)?
      defer { releaseMods?() }
      if system && !modifierNames.isEmpty {
        releaseMods = try Input.pressSystemModifiers(
          modifierNames, ownedKeys: heldSystemKeys(), check: checkActive)
      }
      // Prime window-local tracking before clicking so background AppKit and
      // Electron windows process the press at the right coordinates.
      send(try event(.mouseMoved, start, 0, subtype: 3, number: button == .left ? 2 : nil))
      try pause(milliseconds: 12)
      for index in 1...count {
        try checkActive()
        if system { try window.validate(target, systemPoint: start) }
        do {
          let release = try event(up, start, index, subtype: 3, number: button == .left ? 3 : nil)
          send(try event(down, start, index, subtype: 3, number: button == .left ? 3 : nil))
          defer { send(release) }
          try pause(milliseconds: Double(hold))
        }
        if index < count { try pause(milliseconds: 60) }
      }
    case .drag:
      let steps = try p.integer("steps", default: 24, range: 1...240)
      let duration = try p.integer("durationMs", default: 300, range: 1...5000)
      var releaseMods: (() -> Void)?
      defer { releaseMods?() }
      if system && !modifierNames.isEmpty {
        releaseMods = try Input.pressSystemModifiers(
          modifierNames, ownedKeys: heldSystemKeys(), check: checkActive)
      }
      send(try event(.mouseMoved, start, 0, subtype: 3))
      try pause(milliseconds: 12)
      var releasePoint = start
      var previous = start
      send(try event(down, start, 1, subtype: 0))
      defer {
        if let release = try? event(up, releasePoint, 1, subtype: 0) {
          send(release)
        }
      }
      for step in 1...steps {
        try pause(milliseconds: Double(duration) / Double(steps))
        let t = CGFloat(step) / CGFloat(steps)
        let next = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
        try window.validate(target, systemPoint: system ? next : nil)
        let movement = try event(dragged, next, 1, subtype: 0)
        if system {
          movement.setIntegerValueField(.mouseEventDeltaX, value: Int64(next.x.rounded() - previous.x.rounded()))
          movement.setIntegerValueField(.mouseEventDeltaY, value: Int64(next.y.rounded() - previous.y.rounded()))
        }
        send(movement)
        releasePoint = next
        previous = next
      }
    case .scroll:
      let dx = try p.integer("deltaLinesX", default: 0, range: -10...10)
      let dy = try p.integer("deltaLinesY", default: 0, range: -10...10)
      guard dx != 0 || dy != 0 else { throw HelperError("invalid-input", "Expected a non-zero scroll delta.") }
      try Input.scroll(
        at: start, local: window.localPoint(start), dx: Int32(dx), dy: Int32(dy),
        pid: pid, windowID: window.number)
    default: throw HelperError("internal", "Unexpected pointer method.")
    }
  }
}
