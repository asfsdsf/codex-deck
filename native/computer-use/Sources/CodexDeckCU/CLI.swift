import AppKit
import Foundation

/// Entry point. Modes:
///   (no arguments)        service, and show the control panel (double-click)
///   service               the background service (started via LaunchServices)
///   mcp                   stdio MCP server for Codex
///   status [--no-launch]  JSON status for Codex Deck
///   check                 read-only end-to-end check (JSON)
///   panel [--extension-dir DIR] [--deck-url URL] [--browser-setup | --agents]
///   guide                 permission guide window
///   agents                which agents (Claude Code, ChatGPT, Kimi Code,
///                         Antigravity, Antigravity CLI) have the tools (JSON)
///   connect-agent ID | disconnect-agent ID
///                         add or remove the tools in that agent's MCP settings
///   request-permission accessibility|screen-recording
///   open-settings accessibility|screen-recording
///   settings '{"computerUse":true}'
///   quit, version
@main
enum CodexDeckCU {
  static func main() {
    var arguments = Array(CommandLine.arguments.dropFirst())
    // LaunchServices may pass -psn_… on old systems.
    arguments.removeAll { $0.hasPrefix("-psn_") }
    let command = arguments.first
    let rest = Array(arguments.dropFirst())
    switch command {
    case nil:
      Service.run(showPanel: true)
    case "service":
      Service.run(showPanel: false)
    case "mcp":
      MCPServer().run()
    case "version", "--version":
      print(HelperInfo.version)
    case "help", "--help", "-h":
      print(usage)
    default:
      do {
        try runCommand(command!, rest)
      } catch let error as HelperError {
        printJSON(["error": ["code": error.code, "message": error.message]])
        exit(1)
      } catch {
        printJSON(["error": ["code": "internal", "message": "\(error)"]])
        exit(1)
      }
    }
  }

  static let usage = """
    codex-deck-cu — Codex Deck Computer Use \(HelperInfo.version)
    Commands: mcp, service, status [--no-launch], check, panel, guide,
    request-permission <kind>, open-settings <kind>, drag-helper <kind>,
    reset-permission <kind>, settings <json>, agents, connect-agent <id>,
    disconnect-agent <id>, quit, version
    Agent ids: \(AgentID.allCases.map(\.rawValue).joined(separator: ", "))
    """

  static func printJSON(_ value: Any) {
    print(String(decoding: JSON.encode(value), as: UTF8.self))
  }

  static func option(_ name: String, in arguments: [String]) -> String? {
    guard let index = arguments.firstIndex(of: name), index + 1 < arguments.count else { return nil }
    return arguments[index + 1]
  }

  static func runCommand(_ command: String, _ arguments: [String]) throws {
    switch command {
    case "status":
      let launch = !arguments.contains("--no-launch")
      do {
        let client = try ServiceLauncher.connect(launch: launch)
        printJSON(try client.request("status"))
      } catch let error as HelperError where error.code == "service-unavailable" {
        printJSON([
          "running": false, "version": HelperInfo.version,
          "bundlePath": Bundle.main.bundleURL.path, "error": error.message,
        ])
      }
    case "check":
      printJSON(try ServiceLauncher.connect(launch: true).request("check"))
    case "panel":
      var params: JSONObject = [:]
      if let directory = option("--extension-dir", in: arguments) { params["extensionDirectory"] = directory }
      if let url = option("--deck-url", in: arguments) { params["deckURL"] = url }
      if arguments.contains("--browser-setup") { params["page"] = "browser-setup" }
      if arguments.contains("--agents") { params["page"] = "agents" }
      printJSON(try ServiceLauncher.connect(launch: true).request("showPanel", params))
    case "agents":
      // Runs here rather than in the service: it only reads the agents' settings.
      let servers = HelperServers.all(DeckInfo.load())
      printJSON([
        "servers": servers.map { ["name": $0.name, "command": $0.command, "args": $0.args] },
        "agents": AgentDefinition.all.map { agent -> JSONObject in
          var json = AgentConnector.status(agent, servers: servers).json
          json["title"] = agent.title
          json["configPath"] = agent.configPath
          return json
        },
      ])
    case "connect-agent", "disconnect-agent":
      guard let id = arguments.first, let agent = AgentDefinition.find(id) else {
        throw HelperError(
          "invalid-input",
          "Give an agent: \(AgentID.allCases.map(\.rawValue).joined(separator: ", ")).")
      }
      let servers = HelperServers.all(DeckInfo.load())
      if command == "connect-agent" {
        try AgentConnector.connect(agent, servers: servers)
      } else {
        try AgentConnector.disconnect(agent, servers: servers)
      }
      printJSON(AgentConnector.status(agent, servers: servers).json)
    case "guide":
      printJSON(try ServiceLauncher.connect(launch: true).request("showGuide"))
    case "request-permission", "open-settings", "drag-helper", "reset-permission":
      guard let kind = arguments.first else {
        throw HelperError("invalid-input", "Give accessibility or screen-recording.")
      }
      let method =
        [
          "request-permission": "requestPermission", "open-settings": "openSettings",
          "reset-permission": "resetPermission",
        ][command] ?? "showDragHelper"
      printJSON(try ServiceLauncher.connect(launch: true).request(method, ["kind": kind]))
    case "settings":
      var params: JSONObject = [:]
      if let raw = arguments.first, let object = JSON.decodeObject(Data(raw.utf8)) { params = object }
      printJSON(try ServiceLauncher.connect(launch: true).request("setSettings", params))
    case "tool":
      guard let name = arguments.first else { throw HelperError("invalid-input", "Give a tool name.") }
      let raw = arguments.count > 1 ? arguments[1] : "{}"
      let object = JSON.decodeObject(Data(raw.utf8)) ?? [:]
      printJSON(try ServiceLauncher.connect(launch: true).request("tool", ["name": name, "arguments": object]))
    case "quit":
      if let client = IPCClient.connect() { printJSON(try client.request("quit")) } else {
        printJSON(["quitting": false, "running": false])
      }
    case "preview-cursor":
      if arguments.contains("--standalone") {
        // Testing: play the preview in this process; --capturable lets screenshots see it.
        Overlay.shared.capturable = arguments.contains("--capturable")
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        DispatchQueue.global().async {
          Overlay.shared.preview()
          Thread.sleep(forTimeInterval: 6)
          exit(0)
        }
        app.run()
      }
      printJSON(try ServiceLauncher.connect(launch: true).request("previewCursor"))
    case "capture-display":
      guard let path = arguments.first else { throw HelperError("invalid-input", "capture-display <out.jpg>") }
      let result = try ServiceLauncher.connect(launch: true).request("captureDisplay") as? JSONObject
      guard let base64 = result?["jpeg"] as? String, let data = Data(base64Encoded: base64) else {
        throw HelperError("upstream", "No image.")
      }
      try data.write(to: URL(fileURLWithPath: path))
      printJSON(["path": path, "width": result?["width"] ?? 0, "height": result?["height"] ?? 0])
    case "render-icon":
      // Used by the build script: render-icon <out.png> <pixels>
      guard arguments.count == 2, let size = Int(arguments[1]), size > 0,
        let data = IconArt.png(size: size)
      else { throw HelperError("invalid-input", "render-icon <out.png> <pixels>") }
      try data.write(to: URL(fileURLWithPath: arguments[0]))
    default:
      throw HelperError("invalid-input", "Unknown command \(command).\n\(usage)")
    }
  }
}
