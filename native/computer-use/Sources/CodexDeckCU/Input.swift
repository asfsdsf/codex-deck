import AppKit
import CoreGraphics

/// Synthetic keyboard and mouse input. Events go to one process
/// (`postToPid`) so the app can stay in the background; foreground delivery
/// (through the HID stream, moving the real cursor) is opt-in.
enum Input {
  static let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
    "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "equal": 24, "9": 25, "7": 26, "-": 27,
    "minus": 27, "8": 28, "0": 29, "]": 30, "bracketright": 30, "o": 31, "u": 32, "[": 33,
    "bracketleft": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "apostrophe": 39,
    "k": 40, ";": 41, "semicolon": 41, "\\": 42, "backslash": 42, ",": 43, "comma": 43,
    "/": 44, "slash": 44, "n": 45, "m": 46, ".": 47, "period": 47, "`": 50, "grave": 50,
    "return": 36, "enter": 36, "tab": 48, "space": 49, "backspace": 51, "delete": 51,
    "escape": 53, "esc": 53, "forwarddelete": 117, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "prior": 116, "next": 121, "left": 123, "right": 124,
    "down": 125, "up": 126, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
    "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111, "kpenter": 76,
    "kp0": 82, "kp1": 83, "kp2": 84, "kp3": 85, "kp4": 86, "kp5": 87, "kp6": 88, "kp7": 89,
    "kp8": 91, "kp9": 92, "kpdecimal": 65, "kpmultiply": 67, "kpadd": 69, "kpsubtract": 78,
    "kpdivide": 75, "kpequal": 81, "help": 114, "capslock": 57,
  ]

  static let modifiers: [String: CGEventFlags] = [
    "cmd": .maskCommand, "command": .maskCommand, "super": .maskCommand, "meta": .maskCommand,
    "win": .maskCommand, "ctrl": .maskControl, "control": .maskControl, "alt": .maskAlternate,
    "option": .maskAlternate, "opt": .maskAlternate, "shift": .maskShift, "fn": .maskSecondaryFn,
  ]

  /// Parses xdotool-style combinations such as `cmd+shift+t`, `Return`, `KP_0`.
  static func parse(_ combo: String) throws -> (CGKeyCode, CGEventFlags) {
    var flags: CGEventFlags = []
    var key: CGKeyCode?
    let parts = combo.split(separator: "+", omittingEmptySubsequences: false).map {
      String($0).trimmingCharacters(in: .whitespaces)
    }
    for (offset, raw) in parts.enumerated() {
      let part = raw.isEmpty && offset == parts.count - 1 ? "+" : raw
      let normalized = part.lowercased().replacingOccurrences(of: "_", with: "")
      if offset < parts.count - 1, let flag = modifiers[normalized] {
        flags.insert(flag)
        continue
      }
      if let code = keyCodes[normalized] ?? keyCodes[part.lowercased()] {
        key = code
      } else if part == "+" {
        key = 24
        flags.insert(.maskShift)
      } else {
        throw HelperError("invalid-input", "Unknown key \"\(part)\" in \"\(combo)\".")
      }
    }
    guard let key else { throw HelperError("invalid-input", "No key in \"\(combo)\".") }
    return (key, flags)
  }

  private static func deliver(_ event: CGEvent, pid: pid_t?, foreground: Bool) {
    if foreground || pid == nil {
      event.post(tap: .cghidEventTap)
    } else {
      event.postToPid(pid!)
    }
  }

  static func pressKey(_ combo: String, pid: pid_t?, foreground: Bool = false) throws {
    let (code, flags) = try parse(combo)
    let source = CGEventSource(stateID: .hidSystemState)
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
    else { throw HelperError("internal", "Could not create a key event.") }
    down.flags = flags
    up.flags = flags
    deliver(down, pid: pid, foreground: foreground)
    usleep(12_000)
    deliver(up, pid: pid, foreground: foreground)
    usleep(8_000)
  }

  /// US-layout characters typed with Shift, mapped to their unshifted key.
  static let shifted: [Character: String] = [
    "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9",
    ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",",
    ">": ".", "?": "/", "~": "`",
  ]

  /// The key that types `character` on a US layout, so apps that read key
  /// codes (calculators, games, shortcuts) see the right key as well.
  static func key(for character: Character) -> (CGKeyCode, Bool)? {
    if character == " " { return (49, false) }
    if let base = shifted[character], let code = keyCodes[base] { return (code, true) }
    let text = String(character)
    guard text.unicodeScalars.count == 1, let code = keyCodes[text.lowercased()] else { return nil }
    return (code, character.isUppercase)
  }

  private static func post(
    units: [UInt16], key: CGKeyCode, shift: Bool, source: CGEventSource?, pid: pid_t?,
    foreground: Bool
  ) throws {
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
      let up = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false)
    else { throw HelperError("internal", "Could not create a key event.") }
    if shift {
      down.flags = .maskShift
      up.flags = .maskShift
    }
    units.withUnsafeBufferPointer { buffer in
      down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
      up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
    }
    deliver(down, pid: pid, foreground: foreground)
    deliver(up, pid: pid, foreground: foreground)
  }

  /// Types literal text, one key event per character (many apps read only the
  /// first character of an event). Very long text goes in chunks. New lines
  /// become Return presses.
  static func type(_ text: String, pid: pid_t?, foreground: Bool = false) throws {
    let source = CGEventSource(stateID: .hidSystemState)
    let chunked = text.count > 400
    for (offset, line) in text.components(separatedBy: "\n").enumerated() {
      if offset > 0 { try pressKey("Return", pid: pid, foreground: foreground) }
      if chunked {
        let units = Array(line.utf16)
        var index = 0
        while index < units.count {
          var end = min(index + 16, units.count)
          // Keep surrogate pairs together.
          if end < units.count, UTF16.isLeadSurrogate(units[end - 1]) { end -= 1 }
          try post(
            units: Array(units[index..<end]), key: 0, shift: false, source: source, pid: pid,
            foreground: foreground)
          usleep(6_000)
          index = end
        }
        continue
      }
      for character in line {
        let (code, shift) = key(for: character) ?? (0, false)
        try post(
          units: Array(String(character).utf16), key: code, shift: shift, source: source, pid: pid,
          foreground: foreground)
        usleep(5_000)
      }
    }
  }

  static func mouseTypes(_ button: CGMouseButton) -> (CGEventType, CGEventType, CGEventType) {
    switch button {
    case .right: return (.rightMouseDown, .rightMouseUp, .rightMouseDragged)
    case .center: return (.otherMouseDown, .otherMouseUp, .otherMouseDragged)
    default: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged)
    }
  }

  static func button(_ name: String?) -> CGMouseButton {
    switch name?.lowercased() {
    case "right", "r": return .right
    case "middle", "m", "center": return .center
    default: return .left
    }
  }

  private static func tag(_ event: CGEvent, windowID: CGWindowID?) {
    guard let windowID else { return }
    event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(windowID))
    event.setIntegerValueField(
      .mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(windowID))
  }

  /// Clicks at a global screen point. In the foreground the real cursor moves
  /// and is put back afterwards.
  static func click(
    at point: CGPoint, button: CGMouseButton = .left, count: Int = 1, pid: pid_t?,
    windowID: CGWindowID?, foreground: Bool
  ) {
    let source = CGEventSource(stateID: .hidSystemState)
    let (downType, upType, _) = mouseTypes(button)
    let restore = foreground ? CGEvent(source: nil)?.location : nil
    for click in 1...max(1, min(count, 3)) {
      guard
        let down = CGEvent(
          mouseEventSource: source, mouseType: downType, mouseCursorPosition: point,
          mouseButton: button),
        let up = CGEvent(
          mouseEventSource: source, mouseType: upType, mouseCursorPosition: point,
          mouseButton: button)
      else { return }
      down.setIntegerValueField(.mouseEventClickState, value: Int64(click))
      up.setIntegerValueField(.mouseEventClickState, value: Int64(click))
      tag(down, windowID: windowID)
      tag(up, windowID: windowID)
      deliver(down, pid: pid, foreground: foreground)
      usleep(35_000)
      deliver(up, pid: pid, foreground: foreground)
      usleep(45_000)
    }
    if let restore { CGWarpMouseCursorPosition(restore) }
  }

  static func drag(
    from start: CGPoint, to end: CGPoint, pid: pid_t?, windowID: CGWindowID?, foreground: Bool,
    steps: Int = 24
  ) {
    let source = CGEventSource(stateID: .hidSystemState)
    let restore = foreground ? CGEvent(source: nil)?.location : nil
    func post(_ type: CGEventType, _ point: CGPoint) {
      guard
        let event = CGEvent(
          mouseEventSource: source, mouseType: type, mouseCursorPosition: point,
          mouseButton: .left)
      else { return }
      tag(event, windowID: windowID)
      deliver(event, pid: pid, foreground: foreground)
    }
    post(.leftMouseDown, start)
    usleep(60_000)
    for step in 1...steps {
      let t = CGFloat(step) / CGFloat(steps)
      post(.leftMouseDragged, CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t))
      usleep(12_000)
    }
    post(.leftMouseUp, end)
    if let restore { CGWarpMouseCursorPosition(restore) }
  }

  static func scroll(
    at point: CGPoint, dx: Int32, dy: Int32, pid: pid_t?, windowID: CGWindowID?, foreground: Bool
  ) {
    let source = CGEventSource(stateID: .hidSystemState)
    guard
      let event = CGEvent(
        scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx,
        wheel3: 0)
    else { return }
    event.location = point
    tag(event, windowID: windowID)
    deliver(event, pid: pid, foreground: foreground)
  }
}
