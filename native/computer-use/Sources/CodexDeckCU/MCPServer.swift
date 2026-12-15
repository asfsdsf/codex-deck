import Darwin
import Foundation

/// The stdio MCP server Codex launches (`codex-deck-cu mcp`). It does no
/// privileged work itself: tool calls go to the service, which holds the
/// macOS permissions and is started on demand.
final class MCPServer {
  private let program = ProgramSession()
  private let output = FileHandle.standardOutput
  private let writeLock = NSLock()

  func run() -> Never {
    signal(SIGPIPE, SIG_IGN)
    let reader = LineReader(fd: STDIN_FILENO)
    while let line = reader.readLine() {
      if line.isEmpty { continue }
      handle(line)
    }
    program.reset()
    exit(0)
  }

  private func send(_ message: JSONObject) {
    var data = JSON.encode(message)
    data.append(0x0A)
    writeLock.lock()
    output.write(data)
    writeLock.unlock()
  }

  private func reply(_ id: Any, result: Any) {
    send(["jsonrpc": "2.0", "id": id, "result": result])
  }

  private func reply(_ id: Any, code: Int, message: String) {
    send(["jsonrpc": "2.0", "id": id, "error": ["code": code, "message": message]])
  }

  private func handle(_ line: Data) {
    guard let message = JSON.decodeObject(line) else { return }
    guard let id = message["id"], !(id is NSNull) else { return }  // a notification
    let method = message["method"] as? String ?? ""
    let params = message["params"] as? JSONObject ?? [:]
    switch method {
    case "initialize":
      reply(
        id,
        result: [
          "protocolVersion": params["protocolVersion"] as? String ?? "2025-06-18",
          "capabilities": ["tools": ["listChanged": false]],
          "serverInfo": ["name": "codex-deck-computer-use", "version": HelperInfo.version],
          "instructions": ToolCatalog.instructions,
        ])
    case "ping":
      reply(id, result: [:] as JSONObject)
    case "tools/list":
      reply(id, result: ["tools": ToolCatalog.definitions])
    case "tools/call":
      let name = params["name"] as? String ?? ""
      let arguments = params["arguments"] as? JSONObject ?? [:]
      do {
        reply(id, result: try call(name, arguments))
      } catch let error as HelperError {
        reply(id, result: ["content": [["type": "text", "text": error.message]], "isError": true])
      } catch {
        reply(id, result: ["content": [["type": "text", "text": "\(error)"]], "isError": true])
      }
    default:
      reply(id, code: -32601, message: "Method not found: \(method)")
    }
  }

  private func call(_ name: String, _ arguments: JSONObject) throws -> Any {
    switch name {
    case "cua_get_api_reference": return ToolCatalog.text(ToolCatalog.reference)
    case "cua_reset":
      program.reset()
      return ToolCatalog.text("Cleared this connection’s variables, observations and app handles.")
    case "cua_run_code":
      let code = try arguments.requireString("code")
      _ = try arguments.requireString("description")
      let timeout = try arguments.integer("timeoutMs", default: 120_000, range: 1...600_000)
      return try program.run(code, timeout: timeout)
    default: throw HelperError("invalid-input", "Unknown tool \(name).")
    }
  }
}

/// Starts the service through LaunchServices so it runs as its own app (and
/// macOS checks the app's permissions, not those of the process that started it).
enum ServiceLauncher {
  static func connect(launch: Bool, timeout: TimeInterval = 10) throws -> IPCClient {
    if let client = IPCClient.connect() { return client }
    guard launch else {
      throw HelperError("service-unavailable", "The Computer Use service is not running.")
    }
    try start()
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if let client = IPCClient.connect() { return client }
      Thread.sleep(forTimeInterval: 0.1)
    }
    throw HelperError("service-unavailable", "The Computer Use service did not start.")
  }

  static func start() throws {
    let bundle = Bundle.main.bundleURL
    if bundle.pathExtension == "app" {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
      process.arguments = ["-g", "-j", bundle.path, "--args", "service"]
      try process.run()
      process.waitUntilExit()
      if process.terminationStatus == 0 { return }
    }
    // Development builds outside a bundle: run the binary directly.
    let process = Process()
    process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = ["service"]
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
  }
}
