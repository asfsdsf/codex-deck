import AppKit

enum WindowFocusPolicy {
  /// Decides whether a selected window can receive keyboard input without
  /// forcing the app into the foreground.
  static func checkKeyboardTarget(
    appTerminated: Bool,
    appActive: Bool,
    system: Bool,
    hasSelectedWindow: Bool,
    selectedMinimized: Bool,
    hasActiveWindow: Bool,
    selectedMatchesActive: Bool,
    visibleWindowCount: Int
  ) throws {
    guard !appTerminated, !system || appActive else {
      throw HelperError("conflict", "Target app is no longer active.")
    }
    guard hasSelectedWindow else { return }
    guard !selectedMinimized else {
      throw HelperError("conflict", "Selected window is minimized. Call show() first.")
    }
    if hasActiveWindow {
      guard selectedMatchesActive else {
        throw HelperError("conflict", "Selected window lacks keyboard focus. Call show() and verify focus first.")
      }
    } else if visibleWindowCount != 1 {
      throw HelperError("conflict", "Selected window lacks keyboard focus. Call show() and verify focus first.")
    }
  }
}

extension AppTarget {
  func windows() -> [WindowTarget] {
    ensureManualAccessibility()
    return AX.windows(of: root).compactMap { AX.pid($0) == pid ? WindowTarget($0) : nil }
  }

  /// Prefer AXFocusedWindow, falling back to AXMainWindow so background apps
  /// that drop AXFocusedWindow while inactive still identify their active document.
  func activeWindowElement() -> AXUIElement? {
    AX.element(root, kAXFocusedWindowAttribute) ?? AX.element(root, kAXMainWindowAttribute)
  }

  func isWindowActive(_ window: WindowTarget, among windows: [WindowTarget]) -> Bool {
    if (AX.copy(window.element, kAXMinimizedAttribute) as? Bool) == true { return false }
    if let active = activeWindowElement() { return CFEqual(active, window.element) }
    let visible = windows.filter { (AX.copy($0.element, kAXMinimizedAttribute) as? Bool) != true }
    return visible.count == 1 && CFEqual(visible[0].element, window.element)
  }

  func checkKeyboardTarget(_ selected: WindowTarget?, among windows: [WindowTarget], system: Bool) throws {
    let active = activeWindowElement()
    let visibleCount = windows.filter { (AX.copy($0.element, kAXMinimizedAttribute) as? Bool) != true }.count
    try WindowFocusPolicy.checkKeyboardTarget(
      appTerminated: app.isTerminated,
      appActive: app.isActive,
      system: system,
      hasSelectedWindow: selected != nil,
      selectedMinimized: selected.map { (AX.copy($0.element, kAXMinimizedAttribute) as? Bool) == true } ?? false,
      hasActiveWindow: active != nil,
      selectedMatchesActive: selected.flatMap { sel in active.map { CFEqual($0, sel.element) } } ?? false,
      visibleWindowCount: visibleCount
    )
  }
}

struct WindowTarget {
  let element: AXUIElement
  let frame: CGRect
  let number: CGWindowID

  // Resolve the actual WindowServer number. Matching by size or position alone
  // can silently pick another document with the same geometry.
  private typealias WindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
  private static let windowNumber: WindowNumber? = {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
    return unsafeBitCast(symbol, to: WindowNumber.self)
  }()

  init(element: AXUIElement, frame: CGRect, number: CGWindowID) {
    self.element = element
    self.frame = frame
    self.number = number
  }

  init?(_ element: AXUIElement) {
    var number: CGWindowID = 0
    guard Self.windowNumber?(element, &number) == .success, number != 0,
          let frame = AX.frame(element), !frame.isEmpty else { return nil }
    self.element = element
    self.frame = frame
    self.number = number
  }

  func localPoint(_ screenPoint: CGPoint) -> CGPoint {
    CGPoint(x: screenPoint.x - frame.minX, y: screenPoint.y - frame.minY)
  }

  func info(_ app: AppTarget, among windows: [WindowTarget]) -> JSONObject {
    let minimized = AX.copy(element, kAXMinimizedAttribute) as? Bool ?? false
    return ["windowId": app.surfaces.state(self).id, "appName": app.name, "title": AX.string(element, kAXTitleAttribute) ?? "",
     "bounds": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height],
     "isFocused": app.isWindowActive(self, among: windows),
     "isMinimized": minimized,
     "isOnScreen": !app.app.isHidden && !minimized,
     "onCurrentSpace": NSNull()]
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

/// One app-wide surface and independent observations for each live window.
/// A newly created window reusing a WindowServer number gets a fresh handle.
final class SurfaceState {
  let id = UUID().uuidString
  let element: AXUIElement?
  var snapshot: AppSnapshot?
  var image: ImageMapping?
  var pointer: CGPoint?
  var frame: CGRect?

  init(_ window: WindowTarget? = nil) {
    element = window?.element
    frame = window?.frame
  }
}

final class SurfaceStore {
  private let app = SurfaceState()
  private var windows = [CGWindowID: SurfaceState]()

  func refresh(_ live: [WindowTarget]) {
    var next = [CGWindowID: SurfaceState]()
    for window in live {
      if let existing = windows[window.number], let element = existing.element,
         CFEqual(element, window.element) {
        if existing.frame != window.frame {
          existing.frame = window.frame
          existing.image = nil
          existing.pointer = nil
        }
        next[window.number] = existing
      } else { next[window.number] = SurfaceState(window) }
    }
    windows = next
  }

  func state(_ window: WindowTarget?) -> SurfaceState {
    guard let window else { return app }
    // Every operation enumerates live windows before resolving a target.
    return windows[window.number]!
  }

  func select(_ id: String?, from live: [WindowTarget]) throws -> WindowTarget? {
    guard let id else { return nil }
    let matches = live.filter { windows[$0.number]?.id == id }
    guard matches.count == 1 else {
      throw HelperError("stale", "Unknown, closed or ambiguous window. Choose a windowId from getWindows().")
    }
    return matches[0]
  }
}
