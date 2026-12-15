import AppKit
import ApplicationServices

enum NativeMethod: String, CaseIterable {
  case getCapabilities, listApps, findApps, getApp, launchApp, activate, show, listWindows
  case getState, listActions, getActionSchema, performAction, invoke, toggleMouse, mouseMove
  case click, setValue, selectText, typeText, paste, pressKey, sendKeyEvent, scroll, drag, screenshot
}

/// The service serializes dispatch, but each socket owns all of its references.
final class NativeOperations {
  private let lock = NSLock()
  private var sessions = [UUID: NativeSession]()

  func endProgram(_ connection: UUID) {
    lock.lock()
    defer { lock.unlock() }
    sessions[connection]?.releaseInputs()
  }

  func disconnect(_ connection: UUID) {
    lock.lock()
    defer { lock.unlock() }
    sessions.removeValue(forKey: connection)?.releaseInputs()
  }

  func run(_ name: String, _ params: JSONObject, connection: UUID, deadline: Double?) throws -> Any {
    guard let method = NativeMethod(rawValue: name) else { throw HelperError("invalid-input", "Unknown operation.") }
    lock.lock()
    defer { lock.unlock() }
    let session = sessions[connection] ?? NativeSession()
    sessions[connection] = session
    session.deadline = deadline ?? .infinity
    try session.checkActive()
    if sessions.contains(where: { $0.key != connection && !$0.value.held.isEmpty }) {
      throw HelperError("busy", "Another program is holding a key or mouse button.")
    }
    Log.write("cua \(name)")
    return try session.run(method, params)
  }
}

final class AppTarget {
  let app: NSRunningApplication
  let handle = UUID().uuidString
  var pid: pid_t { app.processIdentifier }
  var name: String { app.localizedName ?? "App \(pid)" }
  var root: AXUIElement { AXUIElementCreateApplication(pid) }
  var snapshot: AppSnapshot?
  var image: ImageMapping?
  var pointer: CGPoint?
  init(_ app: NSRunningApplication) { self.app = app }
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
     "isOnScreen": !app.app.isHidden && (AX.copy(element, kAXMinimizedAttribute) as? Bool) != true,
     "onCurrentSpace": NSNull()]
  }
}

final class NativeSession {
  private var apps = [String: AppTarget]()
  var deadline: Double = .infinity
  var held: [String: () -> Void] = [:]
  var cursor: Bool { HelperSettings.load().showCursor }

  func checkActive() throws {
    guard HelperSettings.load().computerUse else { throw HelperError("disabled", "Computer apps is switched off.") }
    guard !Overlay.shared.isStopped else { throw HelperError("stopped", "The user pressed Esc. Stop and ask the user how to proceed.") }
    guard Date().timeIntervalSince1970 < deadline else { throw HelperError("timeout", "The program expired.") }
  }

  func releaseInputs() {
    for release in held.values { release() }
    held.removeAll()
  }

  private func discover(_ query: String? = nil, installed: Bool = false) -> [JSONObject] {
    let running = Apps.regular
    var rows: [JSONObject] = running.map { app in
      ["id": app.bundleIdentifier ?? String(app.processIdentifier), "displayName": app.localizedName ?? "",
       "isRunning": true, "pid": Int(app.processIdentifier), "isActive": app.isActive,
       "identity": app.bundleURL?.path ?? ""]
    }
    if installed {
      let paths = Set(running.compactMap { $0.bundleURL?.path })
      for url in Apps.installed() where !paths.contains(url.path) {
        rows.append(["id": Bundle(url: url)?.bundleIdentifier ?? url.path, "identity": url.path,
                     "displayName": url.deletingPathExtension().lastPathComponent, "isRunning": false])
      }
    }
    guard let query else { return rows }
    return rows.filter { row in ["displayName", "id", "identity"].contains { row.string($0)?.localizedCaseInsensitiveContains(query) == true } }
  }

  func run(_ method: NativeMethod, _ p: JSONObject) throws -> Any {
    switch method {
    case .getCapabilities:
      return ["platform": "macos", "permissions": Permissions.snapshot, "appLevelAccessibility": true,
              "systemInput": true, "keyboard": ["app", "window"], "browser": false, "sessionLocked": NSNull(),
              "methods": NativeMethod.allCases.map(\.rawValue), "coordinateSpace": "screenshot-pixels"] as JSONObject
    case .listApps: return discover()
    case .findApps: return discover(p.string("query"), installed: true)
    case .getActionSchema: return try ElementActions.schema(p.requireString("action"))
    default: try Permissions.require(.accessibility)
    }
    if method == .getApp {
      let query = try p.requireString("selector")
      let app: NSRunningApplication
      if let running = Apps.running(query) { app = running }
      else if let url = Apps.bundleURL(for: query), url.pathExtension == "app" { app = try Apps.launch(url) }
      else { throw HelperError("not-found", "No matching app. Use cua.findApps(query).") }
      apps = apps.filter { !$0.value.app.isTerminated }
      let target = apps.values.first { $0.pid == app.processIdentifier } ?? AppTarget(app)
      apps[target.handle] = target
      return ["appHandle": target.handle]
    }
    guard let target = apps[try p.requireString("appHandle")], !target.app.isTerminated else {
      throw HelperError("stale", "Unknown or closed app. Call cua.getApp again.")
    }
    let success = ["dispatched": true]
    switch method {
    case .launchApp:
      guard let url = target.app.bundleURL else { throw HelperError("not-found", "No app bundle.") }
      let instance = try Apps.launch(url, newInstance: true)
      return ["dispatched": true, "pid": Int(instance.processIdentifier)] as JSONObject
    case .activate: return ["dispatched": target.app.activate()]
    default: break
    }
    let window = AX.mainWindow(of: target.root).flatMap(WindowTarget.init)
    if method == .listWindows { return window.map { [$0.info(target)] } ?? [] }
    if let id = p.string("windowId"), id != window?.id {
      throw HelperError("stale", "Window changed. Read getWindows() again.")
    }
    if p.bool("useSystemInput") == true && !target.app.isActive {
      throw HelperError("conflict", "System input requires the target to be frontmost.")
    }
    Overlay.shared.observing(appName: target.name, enabled: cursor)
    switch method {
    case .show:
      target.app.unhide()
      if let window {
        if AX.copy(window.element, kAXMinimizedAttribute) as? Bool == true {
          try AX.set(window.element, kAXMinimizedAttribute, kCFBooleanFalse)
        }
        try AX.perform(window.element, kAXRaiseAction)
      }
      return ["dispatched": true, "windowId": window?.id as Any? ?? NSNull(), "foregroundChanged": NSNull()] as JSONObject
    case .getState:
      let snapshot = AppSnapshot(pid: target.pid, appName: target.name, window: window?.element, windowFrame: window?.frame)
      if let window {
        snapshot.mapping = ImageMapping(origin: window.frame.origin, scale: 1, width: Int(window.frame.width),
                                        height: Int(window.frame.height), windowID: window.number)
      }
      var writer = TreeWriter()
      if let window { writer.visit(window.element, depth: 0, snapshot: snapshot, bounds: window.frame) }
      let menu = writer.menuBar(of: target.root, snapshot: snapshot)
      target.snapshot = snapshot
      let lines = writer.lines + (menu.map { ["Menu bar: " + $0] } ?? [])
      return ["tree": lines.joined(separator: "\n"), "snapshotId": String(snapshot.id), "truncated": writer.truncated] as JSONObject
    case .screenshot:
      try Permissions.require(.screenRecording)
      guard let window, let shot = try blocking({ try await Capture.captureWindow(pid: target.pid, near: window.frame) }),
            shot.mapping.windowID == window.number else { throw HelperError("stale", "Selected window is unavailable for capture.") }
      target.image = shot.mapping
      return ["mimeType": "image/jpeg", "data": shot.jpeg.base64EncodedString(), "width": shot.mapping.width,
              "height": shot.mapping.height] as JSONObject
    case .listActions, .performAction, .invoke, .selectText, .setValue:
      let element = try resolveElement(p, target, window)
      if method == .listActions { return ElementActions.names(element) }
      try ElementActions.perform(method, element, p)
    case .pressKey, .sendKeyEvent, .typeText, .paste:
      try keyboard(method, p, target)
    case .click, .mouseMove, .toggleMouse, .drag, .scroll:
      guard let window else { throw HelperError("not-found", "Choose a window first.") }
      try pointer(method, p, target, window)
      if method == .mouseMove {
        let system = p.bool("useSystemInput") == true
        return ["dispatched": true, "hoverRoute": system ? "system-pointer" : "window-message", "systemPointerMoved": system] as JSONObject
      }
    default: throw HelperError("internal", "Unexpected operation.")
    }
    return success
  }

  func resolveElement(_ p: JSONObject, _ target: AppTarget, _ window: WindowTarget?) throws -> AXUIElement {
    guard let snapshot = target.snapshot, String(snapshot.id) == p.string("snapshotId"),
          snapshot.mapping?.windowID == window?.number, let id = p.int("elementId") else {
      throw HelperError("stale", "Read getAccessibilityTree() again on this surface.")
    }
    return try snapshot.element(id)
  }
}
