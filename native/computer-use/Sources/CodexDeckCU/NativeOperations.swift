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
    if let session = sessions.removeValue(forKey: connection) {
      session.releaseInputs()
      DispatchQueue.main.async { WindowPreviews.shared.disconnect(connection) }
    }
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
    return try session.run(method, params, connection: connection)
  }
}

final class AppTarget {
  let app: NSRunningApplication
  let handle = UUID().uuidString
  var pid: pid_t { app.processIdentifier }
  var name: String { app.localizedName ?? "App \(pid)" }
  var root: AXUIElement { AXUIElementCreateApplication(pid) }
  let surfaces = SurfaceStore()
  private var manualAXRequested = false
  init(_ app: NSRunningApplication) { self.app = app }

  func ensureManualAccessibility() {
    guard !manualAXRequested else { return }
    manualAXRequested = true
    AX.enableManualAccessibility(root)
  }
}

final class NativeSession {
  struct HeldKey {
    let pid: pid_t
    let code: CGKeyCode
    let flag: CGEventFlags
    let system: Bool
  }

  struct HeldButton {
    let button: CGMouseButton
    let system: Bool
  }

  private var apps = [String: AppTarget]()
  var deadline: Double = .infinity
  var held: [String: () -> Void] = [:]
  var heldKeys: [String: HeldKey] = [:]
  var heldButtons: [String: HeldButton] = [:]
  var cursor: Bool { HelperSettings.load().showCursor }

  func checkActive() throws {
    guard HelperSettings.load().computerUse else { throw HelperError("disabled", "Computer apps is switched off.") }
    guard !Overlay.shared.isStopped else { throw HelperError("stopped", "The user pressed Esc. Stop and ask the user how to proceed.") }
    guard Date().timeIntervalSince1970 < deadline else { throw HelperError("timeout", "The program expired.") }
  }

  func releaseInputs() {
    for release in held.values { release() }
    held.removeAll()
    heldKeys.removeAll()
    heldButtons.removeAll()
  }

  func heldKeyFlags(pid: pid_t, system: Bool) -> CGEventFlags {
    heldKeys.values.reduce(into: CGEventFlags()) { flags, entry in
      if entry.system == system && (system || entry.pid == pid) {
        flags.formUnion(entry.flag)
      }
    }
  }

  func heldSystemKeys() -> Set<CGKeyCode> {
    Set(heldKeys.values.compactMap { $0.system ? $0.code : nil })
  }

  func heldSystemButtons() -> Set<CGMouseButton> {
    Set(heldButtons.values.compactMap { $0.system ? $0.button : nil })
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

  func run(_ method: NativeMethod, _ p: JSONObject, connection: UUID) throws -> Any {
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
    let idleChecks = HelperSettings.load().idleChecks ?? IdleChecks()
    let success = ["dispatched": true]
    switch method {
    case .launchApp:
      guard let url = target.app.bundleURL else { throw HelperError("not-found", "No app bundle.") }
      let instance = try Apps.launch(url, newInstance: true)
      return ["dispatched": true, "pid": Int(instance.processIdentifier)] as JSONObject
    case .activate:
      if target.app.isActive {
        return ["dispatched": false, "foregroundChanged": false] as JSONObject
      }
      try DesktopActivity.wait(idleChecks.activate, check: checkActive)
      if target.app.isHidden { target.app.unhide() }
      let dispatched = target.app.activate()
      return ["dispatched": dispatched, "foregroundChanged": target.app.isActive] as JSONObject
    default: break
    }
    let windows = target.windows()
    target.surfaces.refresh(windows)
    if method == .listWindows { return windows.map { $0.info(target, among: windows) } }
    let window = try target.surfaces.select(p.string("windowId"), from: windows)
    let surface = target.surfaces.state(window)
    let isRelease = (method == .sendKeyEvent || method == .toggleMouse) && p.string("direction") == "up"
    let usesSystemInput = p.bool("useSystemInput") == true
    if usesSystemInput && !isRelease && !target.app.isActive {
      throw HelperError("conflict", "System input requires the target to be frontmost.")
    }
    if let window, HelperSettings.load().previewsEnabled {
      let key = PreviewKey(connection: connection, surface: surface.id)
      let title = [target.name, AX.string(window.element, kAXTitleAttribute)].compactMap { $0 }.joined(separator: " — ")
      DispatchQueue.main.async {
        WindowPreviews.shared.observe(key, pid: target.pid, number: window.number, frame: window.frame, title: title)
      }
    }
    Overlay.shared.observing(appName: target.name, targetPid: target.pid, systemInput: usesSystemInput, enabled: cursor)
    switch method {
    case .show:
      return try showWindow(target: target, window: window, windows: windows, idlePolicy: idleChecks.show)
    case .getState:
      target.ensureManualAccessibility()
      let previous = surface.snapshot
      surface.snapshot = nil
      let snapshot = try AppSnapshot(options: TreeOptions(p), windowID: window?.number)
      var writer = TreeWriter(snapshot: snapshot, previous: previous?.windowID == window?.number ? previous : nil)
      for item in window.map({ [$0] }) ?? windows {
        writer.visit(item.element, bounds: item.frame)
        if snapshot.truncated { break }
      }
      writer.menuBar(of: target.root)
      surface.snapshot = snapshot
      return ["tree": snapshot.render(previous: previous, showDiff: p.bool("showDiff") == true),
              "snapshotId": snapshot.id, "truncated": snapshot.truncated] as JSONObject
    case .screenshot:
      try Permissions.require(.screenRecording)
      surface.image = nil
      guard let window else { throw HelperError("invalid-input", "Choose a window before capture.") }
      let shot = try blocking { try await Capture.captureWindow(pid: target.pid, number: window.number) }
      try window.validate(target)
      surface.image = shot.mapping
      return ["mimeType": "image/jpeg", "data": shot.jpeg.base64EncodedString(), "width": shot.mapping.width,
              "height": shot.mapping.height] as JSONObject
    case .listActions, .performAction, .invoke, .selectText, .setValue:
      let element = try resolveElement(p, target, window)
      if method == .listActions { return ElementActions.names(element) }
      try ElementActions.perform(method, element, p)
    case .pressKey, .sendKeyEvent, .typeText, .paste:
      try keyboard(method, p, target, window, windows)
    case .click, .mouseMove, .toggleMouse, .drag, .scroll:
      guard let window else { throw HelperError("not-found", "Choose a window first.") }
      try pointer(method, p, target, window)
      if method == .mouseMove {
        return ["dispatched": true, "hoverRoute": usesSystemInput ? "system-pointer" : "window-message", "systemPointerMoved": usesSystemInput] as JSONObject
      }
    default: throw HelperError("internal", "Unexpected operation.")
    }
    return success
  }

  /// Shows or restores a window with minimal desktop disruption: returns without
  /// touching focus or waiting on idle checks when the window is already visible
  /// and active in its app, and hands focus back to the user's previous app if
  /// unhiding/unminimizing caused macOS to activate the target app.
  private func showWindow(
    target: AppTarget, window: WindowTarget?, windows: [WindowTarget], idlePolicy: IdlePolicy
  ) throws -> JSONObject {
    if let window {
      let isMinimized = (AX.copy(window.element, kAXMinimizedAttribute) as? Bool) == true
      let isActiveInApp = target.isWindowActive(window, among: windows)
      if !target.app.isHidden && !isMinimized && isActiveInApp {
        return [
          "dispatched": false,
          "windowId": target.surfaces.state(window).id,
          "foregroundChanged": false,
        ]
      }
      try DesktopActivity.wait(idlePolicy, check: checkActive)
      let previousFront = NSWorkspace.shared.frontmostApplication
      let previousPid = previousFront?.processIdentifier
      if target.app.isHidden { target.app.unhide() }
      if isMinimized {
        try AX.set(window.element, kAXMinimizedAttribute, kCFBooleanFalse)
      }
      var setMain = false
      if !isActiveInApp && AX.isSettable(window.element, kAXMainAttribute) {
        setMain = (try? AX.set(window.element, kAXMainAttribute, kCFBooleanTrue)) != nil
      }
      // Avoid AXRaise when the user is in a different app and AXMain already
      // selected this window, so we do not pop it over the user's window.
      let needsRaise = previousPid == target.pid || isMinimized || !setMain || !target.isWindowActive(window, among: windows)
      if needsRaise {
        try? AX.perform(window.element, kAXRaiseAction)
      }
      restorePreviousFocusIfStolen(previousFront: previousFront, targetPid: target.pid)
      let currentPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
      return [
        "dispatched": true,
        "windowId": target.surfaces.state(window).id,
        "foregroundChanged": currentPid != previousPid,
      ]
    }

    // App-scoped show(): return an already visible window without touching focus.
    let visible = windows.filter { (AX.copy($0.element, kAXMinimizedAttribute) as? Bool) != true }
    if !target.app.isHidden, let chosen = visible.first(where: { target.isWindowActive($0, among: windows) }) ?? visible.first {
      return [
        "dispatched": false,
        "windowId": target.surfaces.state(chosen).id,
        "foregroundChanged": false,
      ]
    }
    try DesktopActivity.wait(idlePolicy, check: checkActive)
    let previousFront = NSWorkspace.shared.frontmostApplication
    let previousPid = previousFront?.processIdentifier
    if target.app.isHidden { target.app.unhide() }
    var live = target.windows()
    target.surfaces.refresh(live)
    var chosen = live.first { (AX.copy($0.element, kAXMinimizedAttribute) as? Bool) != true }
    if chosen == nil, let first = live.first {
      if (AX.copy(first.element, kAXMinimizedAttribute) as? Bool) == true {
        try? AX.set(first.element, kAXMinimizedAttribute, kCFBooleanFalse)
      }
      live = target.windows()
      target.surfaces.refresh(live)
      chosen = live.first { (AX.copy($0.element, kAXMinimizedAttribute) as? Bool) != true } ?? first
    }
    restorePreviousFocusIfStolen(previousFront: previousFront, targetPid: target.pid)
    let currentPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    return [
      "dispatched": true,
      "windowId": chosen.map { target.surfaces.state($0).id } ?? (NSNull() as Any),
      "foregroundChanged": currentPid != previousPid,
    ]
  }

  /// If restoring a background app/window accidentally made macOS activate it,
  /// hand focus back to the app the user was previously using (unless the user
  /// manually switched to a third app).
  private func restorePreviousFocusIfStolen(previousFront: NSRunningApplication?, targetPid: pid_t) {
    guard let previousFront, previousFront.processIdentifier != targetPid,
      !previousFront.isTerminated, !previousFront.isHidden
    else { return }
    let settleUntil = ProcessInfo.processInfo.systemUptime + 0.2
    var returned = false
    while ProcessInfo.processInfo.systemUptime < settleUntil {
      let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
      if frontPid == targetPid {
        if !returned {
          if !previousFront.activate() {
            _ = previousFront.activate(options: NSApplication.ActivationOptions(rawValue: 1 << 1))
          }
          returned = true
        }
      } else if frontPid != previousFront.processIdentifier {
        // User switched to a third app — respect their choice.
        break
      } else if returned {
        break
      }
      Thread.sleep(forTimeInterval: 0.02)
    }
  }

  func resolveElement(_ p: JSONObject, _ target: AppTarget, _ window: WindowTarget?) throws -> AXUIElement {
    guard let snapshot = target.surfaces.state(window).snapshot, snapshot.id == p.string("snapshotId"),
          snapshot.windowID == window?.number, let id = p.string("elementId") else {
      throw HelperError("stale", "Read getAccessibilityTree() again on this surface.")
    }
    let element = try snapshot.element(id)
    guard AX.pid(element) == target.pid, AX.string(element, kAXRoleAttribute) != nil else {
      throw HelperError("stale", "Element is no longer available. Observe again.")
    }
    if let window, let owner = AX.element(element, kAXWindowAttribute), !CFEqual(owner, window.element) {
      throw HelperError("stale", "Element belongs to a different window.")
    }
    return element
  }
}
