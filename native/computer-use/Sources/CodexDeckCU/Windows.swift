import AppKit

extension AppTarget {
  func windows() -> [WindowTarget] {
    AX.windows(of: root).compactMap { AX.pid($0) == pid ? WindowTarget($0) : nil }
  }

  func checkKeyboardTarget(_ selected: WindowTarget?, system: Bool) throws {
    guard !app.isTerminated, !system || app.isActive else {
      throw HelperError("conflict", "Target app is no longer active.")
    }
    if let selected {
      guard let focused = AX.element(root, kAXFocusedWindowAttribute), CFEqual(focused, selected.element) else {
        throw HelperError("conflict", "Selected window lacks keyboard focus. Call show() and verify focus first.")
      }
    }
  }
}

struct WindowTarget {
  let element: AXUIElement
  let frame: CGRect
  let number: CGWindowID
  var id: String { String(number) }

  // Resolve the actual WindowServer number. Matching by size or position alone
  // can silently pick another document with the same geometry.
  private typealias WindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
  private static let windowNumber: WindowNumber? = {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
    return unsafeBitCast(symbol, to: WindowNumber.self)
  }()

  init?(_ element: AXUIElement) {
    var number: CGWindowID = 0
    guard Self.windowNumber?(element, &number) == .success, number != 0,
          let frame = AX.frame(element), !frame.isEmpty else { return nil }
    self.element = element
    self.frame = frame
    self.number = number
  }

  func info(_ app: AppTarget) -> JSONObject {
    ["windowId": id, "appName": app.name, "title": AX.string(element, kAXTitleAttribute) ?? "",
     "bounds": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height],
     "isFocused": AX.element(app.root, kAXFocusedWindowAttribute).map { CFEqual(element, $0) } ?? false,
     "isMinimized": AX.copy(element, kAXMinimizedAttribute) as? Bool ?? false,
     "isOnScreen": !app.app.isHidden && (AX.copy(element, kAXMinimizedAttribute) as? Bool) != true,
     "onCurrentSpace": NSNull()]
  }

  static func select(_ id: String?, from windows: [WindowTarget]) throws -> WindowTarget? {
    guard let id else { return nil }
    let matches = windows.filter { $0.id == id }
    guard matches.count == 1 else {
      throw HelperError("stale", "Unknown, closed or ambiguous window. Choose a windowId from getWindows().")
    }
    return matches[0]
  }

  func validate(_ target: AppTarget, systemPoint: CGPoint? = nil) throws {
    guard !target.app.isTerminated, let current = WindowTarget(element), current.number == number,
          current.frame == frame, AX.pid(element) == target.pid,
          (AX.copy(element, kAXMinimizedAttribute) as? Bool) != true else {
      throw HelperError("stale", "Window has moved, resized, minimized or closed. Observe it again.")
    }
    if let point = systemPoint {
      var hit: AXUIElement?
      guard target.app.isActive,
            AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success,
            let hit, AX.pid(hit) == target.pid,
            CFEqual(AX.element(hit, kAXWindowAttribute) ?? hit, element) else {
        throw HelperError("conflict", "System pointer target is obscured or no longer active.")
      }
    }
  }
}
