import AppKit

/// The long-running helper: holds the macOS permissions, answers the socket,
/// draws the overlay and shows the panel and permission guide.
final class Service: NSObject, NSApplicationDelegate {
  static let shared = Service()

  private var server: IPCServer?
  private let runner = NativeOperations()
  private var showPanelOnLaunch = false

  static func run(showPanel: Bool) -> Never {
    if let client = IPCClient.connect() {
      // Another instance already serves the socket.
      if showPanel { _ = try? client.request("showPanel") }
      exit(0)
    }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    shared.showPanelOnLaunch = showPanel
    app.delegate = shared
    app.run()
    exit(0)
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let server = IPCServer(path: Paths.socket, disconnected: runner.disconnect) { [weak self] connection, method, params in
      guard let self else { throw HelperError("internal", "The service is stopping.") }
      return try self.handle(connection, method, params)
    }
    do {
      try server.start()
      self.server = server
      Log.write("service started pid \(ProcessInfo.processInfo.processIdentifier)")
    } catch {
      Log.write("service failed to start: \(error)")
      NSApp.terminate(nil)
      return
    }
    Overlay.shared.installKeyMonitor()
    if showPanelOnLaunch { PanelController.shared.show() }
    if !Permissions.accessibility || !Permissions.screenRecording, showPanelOnLaunch {
      GuideController.shared.show()
    }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    PanelController.shared.show()
    return false
  }

  func applicationWillTerminate(_ notification: Notification) {
    WindowPreviews.shared.clear()
    server?.stop()
  }

  var status: JSONObject {
    var settings = HelperSettings.load()
    settings.livePreviews = settings.livePreviews ?? true
    return [
      "running": true,
      "version": HelperInfo.version,
      "signing": HelperInfo.signing,
      "pid": ProcessInfo.processInfo.processIdentifier,
      "bundlePath": Bundle.main.bundleURL.path,
      "permissions": Permissions.snapshot,
      "settings": (try? JSONSerialization.jsonObject(
        with: JSONEncoder().encode(settings))) ?? [:],
      "stopped": Overlay.shared.isStopped,
    ]
  }

  private func permission(_ params: JSONObject) throws -> PermissionKind {
    guard let raw = params.string("kind"), let kind = PermissionKind(rawValue: raw) else {
      throw HelperError("invalid-input", "kind must be accessibility or screen-recording.")
    }
    return kind
  }

  private func handle(_ connection: UUID, _ method: String, _ params: JSONObject) throws -> Any {
    switch method {
    case "ping", "status":
      return status
    case "endProgram":
      runner.endProgram(connection)
      return ["ok": true]
    case "cua":
      let name = try params.requireString("method")
      return try runner.run(name, params["params"] as? JSONObject ?? [:], connection: connection, deadline: params.double("deadline"))
    case "check":
      return runner.check()
    case "showPanel":
      try updateSettings(params)
      let page = params.string("page")
      DispatchQueue.main.async {
        // The browser guide opens straight on the step with the folder to drag.
        if page == "browser-setup" { PanelModel.shared.page = .browserSetup }
        if page == "agents" {
          PanelModel.shared.page = .agents
          PanelModel.shared.refreshAgents()
        }
        PanelController.shared.show()
      }
      return ["shown": true]
    case "showGuide":
      DispatchQueue.main.async { GuideController.shared.show() }
      return ["shown": true]
    case "requestPermission":
      let kind = try permission(params)
      if Permissions.isGranted(kind) { return ["granted": true] }
      DispatchQueue.main.async { GuideController.shared.show(focus: kind) }
      return ["granted": false, "shown": true]
    case "openSettings":
      let kind = try permission(params)
      DispatchQueue.main.async { Permissions.openSettings(kind) }
      return ["opened": true]
    case "resetPermission":
      let kind = try permission(params)
      let reset = Permissions.reset(kind)
      DispatchQueue.main.async { GuideController.shared.show(focus: kind) }
      return ["reset": reset, "shown": true]
    case "showDragHelper":
      let kind = try permission(params)
      DispatchQueue.main.async { DragHelper.shared.show(for: kind) }
      return ["shown": true]
    case "setSettings":
      try updateSettings(params)
      return status
    case "clearStop":
      Overlay.shared.clearStop()
      return status
    case "previewCursor":
      DispatchQueue.global().async { Overlay.shared.preview() }
      return ["shown": true]
    case "captureDisplay":
      // Debugging aid (not an MCP tool): the main display as JPEG.
      try Permissions.require(.screenRecording)
      let shot = try blocking { try await Capture.captureDisplay(containing: nil) }
      return ["jpeg": shot.jpeg.base64EncodedString(), "width": shot.mapping.width, "height": shot.mapping.height]
    case "quit":
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { NSApp.terminate(nil) }
      return ["quitting": true]
    default:
      throw HelperError("invalid-input", "Unknown method \(method).")
    }
  }

  private func updateSettings(_ params: JSONObject) throws {
    var settings = HelperSettings.load()
    let before = settings
    if let raw = params["idleChecks"] {
      guard let policies = raw as? JSONObject else { throw HelperError("invalid-input", "Expected idleChecks object.") }
      settings.idleChecks = try IdleChecks.parse(policies, updating: settings.idleChecks ?? IdleChecks())
    }
    if let value = params.bool("computerUse") { settings.computerUse = value }
    if let value = params.bool("browser") { settings.browser = value }
    if let value = params.bool("livePreviews") { settings.livePreviews = value }
    if let value = params.bool("showCursor") { settings.showCursor = value }
    if let value = params.string("extensionDirectory") { settings.extensionDirectory = value }
    if let value = params.string("deckURL") { settings.deckURL = value }
    if settings != before {
      settings.save()
      DispatchQueue.main.async {
        PanelModel.shared.reload()
        if !PanelModel.shared.settings.previewsEnabled { WindowPreviews.shared.clear() }
      }
    }
  }

  /// Relaunches the helper (Screen Recording grants apply to new processes).
  func relaunch() {
    let bundle = Bundle.main.bundleURL
    server?.stop()
    let script = "sleep 0.6; /usr/bin/open -g -j \"\(bundle.path)\" --args service"
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/sh")
    process.arguments = ["-c", script]
    try? process.run()
    NSApp.terminate(nil)
  }
}
