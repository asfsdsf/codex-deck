import AppKit
import CoreGraphics
import Darwin

/// Routes PID-targeted events through SkyLight when available so background
/// windows receive window-local coordinates and WindowServer routing fields.
/// Falls back cleanly to public `CGEvent.postToPid` if any symbol is absent.
final class SkyLightPoster {
  static let shared = SkyLightPoster()

  private typealias PostToPID = @convention(c) (pid_t, CGEvent) -> Void
  private typealias SetWindowLocation = @convention(c) (CGEvent, CGFloat, CGFloat) -> Void
  private typealias SetIntegerField = @convention(c) (CGEvent, UInt32, Int64) -> Void

  private let library: UnsafeMutableRawPointer?
  private let postToPID: PostToPID?
  private let setWindowLocation: SetWindowLocation?
  private let setIntegerField: SetIntegerField?

  private init() {
    let library = dlopen(
      "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
      RTLD_LAZY | RTLD_LOCAL)
    self.library = library
    postToPID = Self.symbol("SLEventPostToPid", in: library).map { unsafeBitCast($0, to: PostToPID.self) }
    setWindowLocation = Self.symbol("CGEventSetWindowLocation", in: library).map {
      unsafeBitCast($0, to: SetWindowLocation.self)
    }
    setIntegerField = Self.symbol("SLEventSetIntegerValueField", in: library).map {
      unsafeBitCast($0, to: SetIntegerField.self)
    }
  }

  deinit {
    if let library { dlclose(library) }
  }

  private static func symbol(_ name: String, in library: UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? {
    if let library, let address = dlsym(library, name) { return address }
    return dlsym(UnsafeMutableRawPointer(bitPattern: -2), name)
  }

  func post(_ event: CGEvent, to pid: pid_t) {
    event.timestamp = DispatchTime.now().uptimeNanoseconds
    event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(pid))
    if let postToPID {
      postToPID(pid, event)
    } else {
      event.postToPid(pid)
    }
  }

  func stampWindow(_ event: CGEvent, pid: pid_t, windowID: CGWindowID, local: CGPoint?) {
    event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(pid))
    event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(windowID))
    event.setIntegerValueField(
      .mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(windowID))
    if let local, let setWindowLocation {
      setWindowLocation(event, local.x, local.y)
    }
    if let setIntegerField {
      setIntegerField(event, 40, Int64(pid))
      for field: UInt32 in [51, 91, 92] {
        setIntegerField(event, field, Int64(windowID))
      }
    }
  }

  func stampField(_ event: CGEvent, field: UInt32, value: Int64) {
    setIntegerField?(event, field, value)
  }
}

/// Synthetic keyboard and mouse input. Events go to one process
/// (`SLEventPostToPid` / `postToPid`) from an isolated `.privateState` source
/// so the app can stay in the background without inheriting the user's live
/// modifier keys or moving the real cursor. Foreground delivery (through the
/// HID stream) is opt-in.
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

  static let modifierKeys: [String: (code: CGKeyCode, flag: CGEventFlags)] = [
    "cmd": (55, .maskCommand), "command": (55, .maskCommand), "super": (55, .maskCommand),
    "meta": (55, .maskCommand), "win": (55, .maskCommand),
    "shift": (56, .maskShift),
    "alt": (58, .maskAlternate), "option": (58, .maskAlternate), "opt": (58, .maskAlternate),
    "ctrl": (59, .maskControl), "control": (59, .maskControl),
    "fn": (63, .maskSecondaryFn),
  ]

  static func modifierFlag(for keyCode: CGKeyCode) -> CGEventFlags? {
    switch keyCode {
    case 55: return .maskCommand
    case 56: return .maskShift
    case 58: return .maskAlternate
    case 59: return .maskControl
    case 63: return .maskSecondaryFn
    default: return nil
    }
  }

  /// Private event source for background PID-routed events so live physical
  /// keyboard modifiers or held mouse buttons never bleed into background apps.
  static func eventSource(foreground: Bool) -> CGEventSource? {
    CGEventSource(stateID: foreground ? .combinedSessionState : .privateState)
  }

  static func clickGroup() -> Int64 {
    Int64(bitPattern: DispatchTime.now().uptimeNanoseconds)
  }

  /// Parses xdotool-style combinations such as `cmd+shift+t`, `Return`, `KP_0`.
  static func parse(_ combo: String) throws -> (CGKeyCode, CGEventFlags) {
    let chord = try parseChord(combo)
    return (chord.key, chord.flags)
  }

  struct Chord {
    var modifiers: [(code: CGKeyCode, flag: CGEventFlags)]
    var key: CGKeyCode
    var flags: CGEventFlags
  }

  static func parseChord(_ combo: String) throws -> Chord {
    var flags: CGEventFlags = []
    var mods: [(code: CGKeyCode, flag: CGEventFlags)] = []
    var seenMods = Set<CGKeyCode>()
    var key: CGKeyCode?
    let parts = combo.split(separator: "+", omittingEmptySubsequences: false).map {
      String($0).trimmingCharacters(in: .whitespaces)
    }
    for (offset, raw) in parts.enumerated() {
      let part = raw.isEmpty && offset == parts.count - 1 ? "+" : raw
      let normalized = part.lowercased().replacingOccurrences(of: "_", with: "")
      if offset < parts.count - 1, let mod = modifierKeys[normalized] {
        flags.insert(mod.flag)
        if seenMods.insert(mod.code).inserted { mods.append(mod) }
        continue
      }
      if let code = keyCodes[normalized] ?? keyCodes[part.lowercased()] {
        key = code
      } else if let mod = modifierKeys[normalized] {
        key = mod.code
        flags.insert(mod.flag)
      } else if part == "+" {
        key = 24
        flags.insert(.maskShift)
        if seenMods.insert(56).inserted { mods.append((56, .maskShift)) }
      } else {
        throw HelperError("invalid-input", "Unknown key \"\(part)\" in \"\(combo)\".")
      }
    }
    guard let key else { throw HelperError("invalid-input", "No key in \"\(combo)\".") }
    return Chord(modifiers: mods, key: key, flags: flags)
  }

  static func requireReleasedButtons(
    except owned: Set<CGMouseButton> = [],
    isPressed: (CGMouseButton) -> Bool = { CGEventSource.buttonState(.combinedSessionState, button: $0) }
  ) throws {
    if [CGMouseButton.left, .right, .center].contains(where: { !owned.contains($0) && isPressed($0) }) {
      throw HelperError("conflict", "A mouse button is currently held by the user. Wait before sending system input.")
    }
  }

  static func requireReleasedKeys(
    _ codes: [CGKeyCode],
    except owned: Set<CGKeyCode> = [],
    isPressed: (CGKeyCode) -> Bool = { CGEventSource.keyState(.combinedSessionState, key: $0) }
  ) throws {
    if codes.contains(where: { !owned.contains($0) && isPressed($0) }) {
      throw HelperError("conflict", "A requested key is currently held by the user. Wait before sending system input.")
    }
  }

  /// Presses system modifier keys for a foreground click/drag and returns a
  /// release closure that releases only the modifiers pressed by this call.
  static func pressSystemModifiers(
    _ names: [String],
    ownedKeys: Set<CGKeyCode> = [],
    check: () throws -> Void
  ) throws -> () -> Void {
    var seen = Set<CGKeyCode>()
    var mods: [(code: CGKeyCode, flag: CGEventFlags)] = []
    for name in names {
      guard let mod = modifierKeys[name.lowercased()] else {
        throw HelperError("invalid-input", "Unknown modifier.")
      }
      if seen.insert(mod.code).inserted { mods.append(mod) }
    }
    if mods.isEmpty { return {} }
    try requireReleasedKeys(mods.map(\.code), except: ownedKeys)
    let source = eventSource(foreground: true)
    var runningFlags = CGEventSource.flagsState(.combinedSessionState)
    var pairs: [(down: CGEvent, up: CGEvent)] = []
    for mod in mods {
      let before = runningFlags
      runningFlags.insert(mod.flag)
      guard let down = CGEvent(keyboardEventSource: source, virtualKey: mod.code, keyDown: true),
        let up = CGEvent(keyboardEventSource: source, virtualKey: mod.code, keyDown: false)
      else { throw HelperError("internal", "Could not create a modifier key event.") }
      down.flags = runningFlags
      up.flags = before
      pairs.append((down, up))
    }
    var pressed = 0
    let release = {
      while pressed > 0 {
        pressed -= 1
        deliver(pairs[pressed].up, pid: nil, foreground: true)
        if pressed > 0 { usleep(8_000) }
      }
    }
    do {
      for pair in pairs {
        try check()
        deliver(pair.down, pid: nil, foreground: true)
        pressed += 1
        usleep(8_000)
      }
    } catch {
      release()
      throw error
    }
    return release
  }

  static func deliver(_ event: CGEvent, pid: pid_t?, foreground: Bool) {
    if foreground || pid == nil {
      DesktopActivity.shared.post(event)
    } else {
      SkyLightPoster.shared.post(event, to: pid!)
    }
  }

  static func pressKey(
    _ combo: String, pid: pid_t?, foreground: Bool = false, baseFlags: CGEventFlags = [],
    ownedKeys: Set<CGKeyCode> = [], check: () throws -> Void = {}
  ) throws {
    let chord = try parseChord(combo)
    let allCodes = chord.modifiers.map(\.code) + [chord.key]
    if foreground { try requireReleasedKeys(allCodes, except: ownedKeys) }
    let source = eventSource(foreground: foreground)
    var runningFlags = foreground ? baseFlags.union(CGEventSource.flagsState(.combinedSessionState)) : baseFlags
    var steps: [(down: CGEvent, up: CGEvent)] = []
    var seen = Set<CGKeyCode>()
    for mod in chord.modifiers {
      guard seen.insert(mod.code).inserted else { continue }
      let before = runningFlags
      runningFlags.insert(mod.flag)
      guard let down = CGEvent(keyboardEventSource: source, virtualKey: mod.code, keyDown: true),
        let up = CGEvent(keyboardEventSource: source, virtualKey: mod.code, keyDown: false)
      else { throw HelperError("internal", "Could not create a key event.") }
      down.flags = runningFlags
      up.flags = before
      steps.append((down, up))
    }
    let finalBefore = runningFlags
    runningFlags.formUnion(chord.flags)
    guard let keyDown = CGEvent(keyboardEventSource: source, virtualKey: chord.key, keyDown: true),
      let keyUp = CGEvent(keyboardEventSource: source, virtualKey: chord.key, keyDown: false)
    else { throw HelperError("internal", "Could not create a key event.") }
    keyDown.flags = runningFlags
    keyUp.flags = modifierFlag(for: chord.key) != nil ? finalBefore : runningFlags
    steps.append((keyDown, keyUp))

    var pressed = 0
    defer {
      while pressed > 0 {
        pressed -= 1
        deliver(steps[pressed].up, pid: pid, foreground: foreground)
        usleep(8_000)
      }
    }
    for (index, step) in steps.enumerated() {
      try check()
      deliver(step.down, pid: pid, foreground: foreground)
      pressed += 1
      usleep(index == steps.count - 1 ? 12_000 : 8_000)
    }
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

  static func makeUnicodeEvents(
    units: [UInt16], key: CGKeyCode, shift: Bool, source: CGEventSource?,
    baseFlags: CGEventFlags = []
  ) throws -> (down: CGEvent, up: CGEvent) {
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
      let up = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false)
    else { throw HelperError("internal", "Could not create a key event.") }
    // Always set flags explicitly so live user modifiers never leak into
    // background typing events.
    let flags: CGEventFlags = shift ? baseFlags.union(.maskShift) : baseFlags
    down.flags = flags
    up.flags = flags
    units.withUnsafeBufferPointer { buffer in
      down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
      up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
    }
    return (down, up)
  }

  private static func post(
    units: [UInt16], key: CGKeyCode, shift: Bool, source: CGEventSource?, pid: pid_t?,
    foreground: Bool, baseFlags: CGEventFlags
  ) throws {
    let pair = try makeUnicodeEvents(
      units: units, key: key, shift: shift, source: source, baseFlags: baseFlags)
    deliver(pair.down, pid: pid, foreground: foreground)
    deliver(pair.up, pid: pid, foreground: foreground)
  }

  /// Types literal text, one key event per character (many apps read only the
  /// first character of an event). Very long text goes in chunks. New lines
  /// become Return presses and tabs become Tab presses.
  static func type(
    _ text: String, pid: pid_t?, foreground: Bool = false, baseFlags: CGEventFlags = [],
    check: () throws -> Void
  ) throws {
    let source = eventSource(foreground: foreground)
    let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
    let chunked = normalized.count > 400
    for (offset, line) in normalized.components(separatedBy: "\n").enumerated() {
      try check()
      if offset > 0 {
        try pressKey("Return", pid: pid, foreground: foreground, baseFlags: baseFlags, check: check)
      }
      if chunked {
        for (tabIndex, segment) in line.components(separatedBy: "\t").enumerated() {
          try check()
          if tabIndex > 0 {
            try pressKey("Tab", pid: pid, foreground: foreground, baseFlags: baseFlags, check: check)
          }
          let units = Array(segment.utf16)
          var index = 0
          while index < units.count {
            try check()
            var end = min(index + 16, units.count)
            // Keep surrogate pairs together.
            if end < units.count, UTF16.isLeadSurrogate(units[end - 1]) { end -= 1 }
            try post(
              units: Array(units[index..<end]), key: 0, shift: false, source: source, pid: pid,
              foreground: foreground, baseFlags: baseFlags)
            usleep(6_000)
            index = end
          }
        }
        continue
      }
      for character in line {
        try check()
        if character == "\t" {
          try pressKey("Tab", pid: pid, foreground: foreground, baseFlags: baseFlags, check: check)
          continue
        }
        let (code, shift) = key(for: character) ?? (0, false)
        try post(
          units: Array(String(character).utf16), key: code, shift: shift, source: source, pid: pid,
          foreground: foreground, baseFlags: baseFlags)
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

  static func tag(_ event: CGEvent, pid: pid_t, windowID: CGWindowID?, local: CGPoint?) {
    guard let windowID else { return }
    SkyLightPoster.shared.stampWindow(event, pid: pid, windowID: windowID, local: local)
  }

  static func mouse(
    _ type: CGEventType, at point: CGPoint, local: CGPoint?, button: CGMouseButton,
    pid: pid_t, windowID: CGWindowID, flags: CGEventFlags, count: Int = 1,
    group: Int64? = nil, subtype: Int64 = 3, number: Int64? = nil, foreground: Bool = false
  ) throws -> CGEvent {
    let source = eventSource(foreground: foreground)
    guard let event = CGEvent(
      mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    else { throw HelperError("internal", "Could not create a mouse event.") }
    event.setIntegerValueField(.mouseEventClickState, value: type == .mouseMoved ? 0 : Int64(count))
    event.flags = flags
    if foreground {
      if let group { event.setIntegerValueField(.mouseEventNumber, value: group) }
    } else {
      tag(event, pid: pid, windowID: windowID, local: local)
      let fields: [(UInt32, Int64)] = [
        (1, type == .mouseMoved ? 0 : Int64(count)),
        (3, Int64(button.rawValue)),
        (7, subtype),
      ]
      for (field, value) in fields {
        SkyLightPoster.shared.stampField(event, field: field, value: value)
      }
      if let group { SkyLightPoster.shared.stampField(event, field: 58, value: group) }
      if let number { SkyLightPoster.shared.stampField(event, field: 0, value: number) }
    }
    return event
  }

  static func makeScrollEvent(
    at point: CGPoint, local: CGPoint?, dx: Int32, dy: Int32, pid: pid_t, windowID: CGWindowID
  ) throws -> CGEvent {
    let source = eventSource(foreground: false)
    guard let event = CGEvent(
      scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: dy,
      wheel2: dx, wheel3: 0)
    else { throw HelperError("internal", "Could not create a scroll event.") }
    event.location = point
    // Clear flags explicitly so user's held Cmd/Option/Shift never turn a
    // background scroll into zoom or horizontal scroll.
    event.flags = []
    tag(event, pid: pid, windowID: windowID, local: local)
    return event
  }

  static func scroll(
    at point: CGPoint, local: CGPoint?, dx: Int32, dy: Int32, pid: pid_t, windowID: CGWindowID
  ) throws {
    let primer = try mouse(
      .mouseMoved, at: point, local: local, button: .left, pid: pid, windowID: windowID,
      flags: [], count: 0, group: clickGroup(), subtype: 3, foreground: false)
    let wheel = try makeScrollEvent(
      at: point, local: local, dx: dx, dy: dy, pid: pid, windowID: windowID)
    deliver(primer, pid: pid, foreground: false)
    usleep(12_000)
    deliver(wheel, pid: pid, foreground: false)
  }
}
