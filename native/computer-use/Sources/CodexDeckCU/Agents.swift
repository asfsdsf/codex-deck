import AppKit
import Foundation

/// The user's home folder. HOME comes first so a test can point the helper
/// (and the agent CLIs it runs) at a scratch folder.
enum Home {
  static var url: URL {
    URL(
      fileURLWithPath: ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory(),
      isDirectory: true)
  }
  static func path(_ relative: String) -> String { url.appendingPathComponent(relative).path }
}

/// How an agent starts one of the helper's MCP servers.
struct MCPServerSpec: Equatable {
  var name: String
  var command: String
  var args: [String]
  var json: JSONObject { ["command": command, "args": args] }
}

/// What the user's own Codex Deck publishes in ~/.codex-deck/browser/deck.json
/// (builtin-plugins/own/browser.ts, publishDeck). Only the Codex Deck that
/// serves the user's own Codex home writes it, and a dev server never takes
/// it from one that is running, so the panel trusts it over the address and
/// folder the last Codex Deck to open the panel left in settings.json.
struct DeckInfo: Equatable {
  var url: String?
  var extensionDirectory: String?
  var browserMCP: MCPServerSpec?

  static var path: URL {
    if let directory = ProcessInfo.processInfo.environment["CODEX_DECK_BROWSER_STATE_DIR"] {
      return URL(fileURLWithPath: directory).appendingPathComponent("deck.json")
    }
    return Home.url.appendingPathComponent(".codex-deck/browser/deck.json")
  }

  static func load() -> DeckInfo {
    guard let data = try? Data(contentsOf: path), let json = JSON.decodeObject(data) else {
      return DeckInfo()
    }
    var info = DeckInfo(url: json.string("url"), extensionDirectory: json.string("extensionDir"))
    if let browser = json["browserMcp"] as? JSONObject, let command = browser.string("command"),
      let args = browser["args"] as? [String]
    {
      info.browserMCP = MCPServerSpec(name: HelperServers.browserName, command: command, args: args)
    }
    return info
  }
}

/// The MCP servers the helper hands to agents: its own computer use server,
/// and Codex Deck's browser server once Codex Deck has said how to start it.
enum HelperServers {
  static let computerUseName = "codex-deck-computer-use"
  static let browserName = "codex-deck-browser"

  static var computerUse: MCPServerSpec {
    MCPServerSpec(
      name: computerUseName,
      command: Bundle.main.executablePath ?? CommandLine.arguments[0],
      args: ["mcp"])
  }

  static func all(_ deck: DeckInfo) -> [MCPServerSpec] {
    [computerUse] + (deck.browserMCP.map { [$0] } ?? [])
  }

  /// `{"mcpServers": {...}}`, the shape most agents' MCP settings take,
  /// laid out for people to read (command before args, one server a block).
  static func configJSON(_ servers: [MCPServerSpec]) -> String {
    func quote(_ value: String) -> String {
      let data = try? JSONSerialization.data(
        withJSONObject: value, options: [.fragmentsAllowed, .withoutEscapingSlashes])
      return data.map { String(decoding: $0, as: UTF8.self) } ?? "\"\""
    }
    var lines = ["{", "  \"mcpServers\": {"]
    for (index, server) in servers.enumerated() {
      lines += [
        "    \(quote(server.name)): {",
        "      \"command\": \(quote(server.command)),",
        "      \"args\": [\(server.args.map(quote).joined(separator: ", "))]",
        index == servers.count - 1 ? "    }" : "    },",
      ]
    }
    lines += ["  }", "}"]
    return lines.joined(separator: "\n")
  }

  /// What "Manual setup" copies for the user to paste into another agent.
  static func instructions(_ servers: [MCPServerSpec]) -> String {
    let browser = servers.contains { $0.name == browserName }
    var lines = [
      "Connect yourself to Codex Deck Computer Use on this Mac. Add these MCP servers (stdio) to your MCP configuration, keeping each command and its arguments exactly as written:",
      "",
      configJSON(servers),
      "",
      "\(computerUseName) lets you read and operate the apps on this Mac.",
    ]
    if browser {
      lines.append(
        "\(browserName) lets you read and operate pages in my Chrome or Edge through the Codex Deck Browser extension."
      )
    }
    lines.append("")
    lines.append(
      "If your MCP settings use another format (for example TOML), write the same servers in that format. When you are done, tell me to quit and reopen you so the tools load."
    )
    return lines.joined(separator: "\n")
  }
}

/// Where an agent keeps its MCP servers, and how the helper changes them.
enum AgentStore {
  /// ~/.claude.json (user scope), changed with `claude mcp add|remove -s user`.
  case claudeCLI
  /// ~/.codex/config.toml, changed with `codex mcp add|remove`.
  case codexCLI
  /// A JSON file under the home folder with an `mcpServers` object.
  case jsonFile(String)
}

enum AgentID: String, CaseIterable {
  case claudeCode = "claude-code"
  case chatgpt
  case kimiCode = "kimi-code"
  case antigravity
  case antigravityCLI = "antigravity-cli"
}

/// An agent the panel can connect to the helper's tools.
struct AgentDefinition {
  let id: AgentID
  let title: String
  /// Apps whose icon stands for the agent, in order of preference.
  let iconBundleIDs: [String]
  /// The agent is a command-line tool (drawn with a terminal badge).
  let isCLI: Bool
  let store: AgentStore
  /// Command-line tools whose presence means the agent is installed.
  let commands: [String]
  /// Apps whose presence means the agent is installed.
  let appBundleIDs: [String]
  /// Folders under the home folder whose presence means it is installed.
  let folders: [String]

  static let all: [AgentDefinition] = [
    AgentDefinition(
      id: .claudeCode, title: "Claude Code", iconBundleIDs: ["com.anthropic.claudefordesktop"],
      isCLI: true, store: .claudeCLI, commands: ["claude"], appBundleIDs: [], folders: []),
    AgentDefinition(
      id: .chatgpt, title: "ChatGPT (Codex)", iconBundleIDs: ["com.openai.codex", "com.openai.chat"],
      isCLI: false, store: .codexCLI, commands: ["codex"], appBundleIDs: ["com.openai.codex"],
      folders: []),
    AgentDefinition(
      id: .kimiCode, title: "Kimi Code",
      iconBundleIDs: ["com.kimi.code.desktop", "com.moonshot.kimichat.kmp.mac"], isCLI: true,
      store: .jsonFile(".kimi-code/mcp.json"), commands: ["kimi"],
      appBundleIDs: ["com.kimi.code.desktop"], folders: [".kimi-code"]),
    AgentDefinition(
      id: .antigravity, title: "Antigravity", iconBundleIDs: ["com.google.antigravity"],
      isCLI: false, store: .jsonFile(".gemini/antigravity/mcp_config.json"), commands: [],
      appBundleIDs: ["com.google.antigravity"], folders: [".gemini/antigravity"]),
    AgentDefinition(
      id: .antigravityCLI, title: "Antigravity CLI", iconBundleIDs: ["com.google.antigravity"],
      isCLI: true, store: .jsonFile(".gemini/config/mcp_config.json"), commands: ["agy"],
      appBundleIDs: [], folders: [".gemini/antigravity-cli"]),
  ]

  static func find(_ id: String) -> AgentDefinition? { all.first { $0.id.rawValue == id } }

  /// Where the agent's MCP servers live, as the panel names it.
  var configPath: String {
    switch store {
    case .claudeCLI: return Home.path(".claude.json")
    case .codexCLI: return Home.path(".codex/config.toml")
    case .jsonFile(let relative): return Home.path(relative)
    }
  }

  /// The ChatGPT app ships a Codex CLI of its own.
  private var bundledCommand: String? {
    guard id == .chatgpt,
      let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.openai.codex")
    else { return nil }
    let path = app.appendingPathComponent(
      "Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
    ).path
    return FileManager.default.isExecutableFile(atPath: path) ? path : nil
  }

  /// The command-line tool that changes the agent's settings, if it needs one.
  func tool() -> String? {
    switch store {
    case .claudeCLI: return CommandLineTools.find("claude")
    case .codexCLI: return CommandLineTools.find("codex") ?? bundledCommand
    case .jsonFile: return nil
    }
  }

  func isInstalled() -> Bool {
    let manager = FileManager.default
    if folders.contains(where: { manager.fileExists(atPath: Home.path($0)) }) { return true }
    if appBundleIDs.contains(where: {
      NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) != nil
    }) {
      return true
    }
    return commands.contains { CommandLineTools.find($0) != nil }
  }
}

/// How one of the helper's servers stands in an agent's settings.
enum ServerState: String {
  case missing
  /// Present and starts this helper (or Codex Deck's browser server).
  case current
  /// Present but starts something else (an older copy, another checkout).
  case outdated
  /// Present but switched off.
  case disabled
}

struct AgentStatus: Equatable {
  var id: AgentID
  var installed: Bool
  var servers: [String: ServerState]
  var error: String?
  /// Other agents whose settings are the same file (one links to the other),
  /// so switching this one switches them too.
  var sharesSettingsWith: [AgentID] = []

  /// Every server the helper offers is in place.
  var connected: Bool { !servers.isEmpty && servers.values.allSatisfy { $0 == .current } }
  /// Some of the helper's servers are there, but not all of them as they should be.
  var partial: Bool { !connected && servers.values.contains { $0 != .missing } }

  var json: JSONObject {
    var object: JSONObject = [
      "id": id.rawValue, "installed": installed, "connected": connected,
      "servers": servers.mapValues { $0.rawValue },
    ]
    if let error { object["error"] = error }
    if !sharesSettingsWith.isEmpty {
      object["sharesSettingsWith"] = sharesSettingsWith.map(\.rawValue)
    }
    return object
  }
}

/// An error as one readable sentence, not Foundation's debug dump.
func describe(_ error: Error) -> String {
  (error as? HelperError)?.message ?? error.localizedDescription
}

/// Reads and changes agents' MCP settings.
enum AgentConnector {
  static func status(_ agent: AgentDefinition, servers: [MCPServerSpec]) -> AgentStatus {
    var status = AgentStatus(id: agent.id, installed: agent.isInstalled(), servers: [:])
    let file = JSONStore.realPath(agent.configPath)
    status.sharesSettingsWith = AgentDefinition.all
      .filter { $0.id != agent.id && JSONStore.realPath($0.configPath) == file }
      .map(\.id)
    do {
      let entries = try readEntries(agent)
      for server in servers {
        status.servers[server.name] = state(of: entries[server.name], for: server)
      }
    } catch {
      status.error = describe(error)
      for server in servers { status.servers[server.name] = .missing }
    }
    return status
  }

  static func connect(_ agent: AgentDefinition, servers: [MCPServerSpec]) throws {
    guard agent.isInstalled() else {
      throw HelperError("not-installed", "\(agent.title) was not found on this Mac.")
    }
    let entries = try readEntries(agent)
    let needed = servers.filter { state(of: entries[$0.name], for: $0) != .current }
    guard !needed.isEmpty else { return }
    switch agent.store {
    case .jsonFile:
      try JSONStore.update(agent.configPath) { mcpServers in
        for server in needed { mcpServers[server.name] = server.json }
      }
    case .claudeCLI, .codexCLI:
      let tool = try requireTool(agent)
      for server in needed {
        if entries[server.name] != nil {
          _ = try? runAgentTool(agent, tool, removeArguments(agent, server.name))
        }
        try runAgentTool(agent, tool, addArguments(agent, server))
      }
    }
  }

  static func disconnect(_ agent: AgentDefinition, servers: [MCPServerSpec]) throws {
    // Both names, even while Codex Deck has not said how to start the browser server.
    let names = Set(servers.map(\.name) + [HelperServers.computerUseName, HelperServers.browserName])
    switch agent.store {
    case .jsonFile:
      guard FileManager.default.fileExists(atPath: agent.configPath) else { return }
      try JSONStore.update(agent.configPath) { mcpServers in
        // Ours by name, or an entry under another name that starts one of them.
        let ours = mcpServers.filter { name, value in
          let entry = value as? JSONObject
          let command = entry?["command"] as? String
          let args = entry?["args"] as? [String] ?? []
          return names.contains(name)
            || servers.contains { $0.command == command && $0.args == args }
        }
        for name in ours.keys { mcpServers.removeValue(forKey: name) }
      }
    case .claudeCLI, .codexCLI:
      let entries = try readEntries(agent)
      let present = names.filter { entries[$0] != nil }
      guard !present.isEmpty else { return }
      let tool = try requireTool(agent)
      for name in present.sorted() { try runAgentTool(agent, tool, removeArguments(agent, name)) }
    }
  }

  // MARK: Reading

  /// The agent's MCP servers by name ([:] when it has no settings yet).
  static func readEntries(_ agent: AgentDefinition) throws -> [String: JSONObject] {
    switch agent.store {
    case .claudeCLI:
      return try JSONStore.servers(agent.configPath)
    case .jsonFile:
      return try JSONStore.servers(agent.configPath)
    case .codexCLI:
      guard let data = FileManager.default.contents(atPath: agent.configPath) else { return [:] }
      return TOMLServers.entries(String(decoding: data, as: UTF8.self))
    }
  }

  static func state(of entry: JSONObject?, for server: MCPServerSpec) -> ServerState {
    guard let entry else { return .missing }
    if entry["enabled"] as? Bool == false || entry["disabled"] as? Bool == true { return .disabled }
    let command = entry["command"] as? String
    let args = entry["args"] as? [String] ?? []
    return command == server.command && args == server.args ? .current : .outdated
  }

  // MARK: Agent command-line tools

  private static func requireTool(_ agent: AgentDefinition) throws -> String {
    guard let tool = agent.tool() else {
      let name = agent.store.toolName
      throw HelperError(
        "not-installed", "The \(name) command was not found, so \(agent.title) cannot be changed.")
    }
    return tool
  }

  private static func addArguments(_ agent: AgentDefinition, _ server: MCPServerSpec) -> [String] {
    switch agent.store {
    case .claudeCLI: return ["mcp", "add", "-s", "user", server.name, "--", server.command] + server.args
    default: return ["mcp", "add", server.name, "--", server.command] + server.args
    }
  }

  private static func removeArguments(_ agent: AgentDefinition, _ name: String) -> [String] {
    switch agent.store {
    case .claudeCLI: return ["mcp", "remove", "-s", "user", name]
    default: return ["mcp", "remove", name]
    }
  }

  /// Runs the agent's own CLI against the same files the panel reads: the
  /// default Codex home and Claude Code's default settings.
  @discardableResult
  private static func runAgentTool(_ agent: AgentDefinition, _ tool: String, _ arguments: [String])
    throws -> String
  {
    var environment: [String: String?] = [:]
    switch agent.store {
    case .codexCLI: environment["CODEX_HOME"] = Home.path(".codex")
    case .claudeCLI: environment["CLAUDE_CONFIG_DIR"] = .some(nil)
    case .jsonFile: break
    }
    let result = try CommandLineTools.run(tool, arguments, environment: environment)
    guard result.status == 0 else {
      let output = result.output.trimmingCharacters(in: .whitespacesAndNewlines)
      throw HelperError(
        "upstream",
        "\(agent.store.toolName) \(arguments.prefix(3).joined(separator: " ")) failed"
          + (output.isEmpty ? "." : ": \(output.suffix(300))"))
    }
    return result.output
  }
}

extension AgentStore {
  var toolName: String {
    switch self {
    case .claudeCLI: return "claude"
    case .codexCLI: return "codex"
    case .jsonFile: return "agent"
    }
  }
}

/// `mcpServers` JSON files (Kimi Code, Antigravity, Claude Code's ~/.claude.json).
enum JSONStore {
  static func servers(_ path: String) throws -> [String: JSONObject] {
    guard let root = try read(path) else { return [:] }
    let servers = root["mcpServers"] as? JSONObject ?? [:]
    return servers.compactMapValues { $0 as? JSONObject }
  }

  /// The file's top-level object; nil when it does not exist or is empty.
  static func read(_ path: String) throws -> JSONObject? {
    guard let data = FileManager.default.contents(atPath: path) else { return nil }
    if String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return nil
    }
    guard let root = JSON.decodeObject(data) else {
      throw HelperError("invalid-config", "\(path) is not valid JSON; fix it or move it aside first.")
    }
    return root
  }

  /// The file a settings path names once symbolic links are followed. Some
  /// setups link one agent's file to another's (Antigravity's to the CLI's);
  /// writing must replace the file, not the link.
  static func realPath(_ path: String) -> String {
    var current = path
    for _ in 0..<16 {
      guard let destination = try? FileManager.default.destinationOfSymbolicLink(atPath: current)
      else { return current }
      current =
        destination.hasPrefix("/")
        ? destination
        : URL(fileURLWithPath: current).deletingLastPathComponent()
          .appendingPathComponent(destination).standardizedFileURL.path
    }
    return current
  }

  /// Changes `mcpServers` and writes the file back in one step, keeping its
  /// permissions and every other setting in it. A path that is a symbolic
  /// link stays one: the file it points to is written.
  static func update(_ settingsPath: String, _ change: (inout JSONObject) -> Void) throws {
    let manager = FileManager.default
    let path = realPath(settingsPath)
    let before = manager.contents(atPath: path)
    var root = try read(path) ?? [:]
    var servers = root["mcpServers"] as? JSONObject ?? [:]
    change(&servers)
    root["mcpServers"] = servers
    let data = try JSONSerialization.data(
      withJSONObject: root, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
    let url = URL(fileURLWithPath: path)
    // Foundation writes `"key" : value`; the agents write `"key": value`. An
    // unescaped quote followed by " : " only occurs between a key and its value.
    let text = String(decoding: data, as: UTF8.self)
      .replacingOccurrences(of: #"(?<!\\)" : "#, with: "\": ", options: .regularExpression)
    try manager.createDirectory(
      at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    // Another program changed the file while we read it: try again rather than lose its edit.
    guard manager.contents(atPath: path) == before else {
      throw HelperError("conflict", "\(path) changed while it was being updated; try again.")
    }
    let mode = (try? manager.attributesOfItem(atPath: path)[.posixPermissions] as? NSNumber)?
      .int16Value
    let temporary = url.deletingLastPathComponent().appendingPathComponent(
      ".\(url.lastPathComponent).codex-deck-\(ProcessInfo.processInfo.processIdentifier)")
    try Data((text + "\n").utf8).write(to: temporary)
    do {
      if let mode {
        try manager.setAttributes(
          [.posixPermissions: NSNumber(value: mode)], ofItemAtPath: temporary.path)
      }
      if before == nil {
        try manager.moveItem(at: temporary, to: url)
      } else {
        _ = try manager.replaceItemAt(url, withItemAt: temporary)
      }
    } catch {
      try? manager.removeItem(at: temporary)
      throw error
    }
  }
}

/// Just enough TOML to tell whether Codex's config.toml starts the helper:
/// each `[mcp_servers.<name>]` table's command, args and enabled values.
enum TOMLServers {
  static func entries(_ text: String) -> [String: JSONObject] {
    var result: [String: JSONObject] = [:]
    var current: String?
    for rawLine in text.components(separatedBy: .newlines) {
      let line = rawLine.trimmingCharacters(in: .whitespaces)
      if line.hasPrefix("[") {
        current = serverName(header: line)
        if let current, result[current] == nil { result[current] = [:] }
        continue
      }
      guard let current, let equals = line.firstIndex(of: "=") else { continue }
      let key = line[..<equals].trimmingCharacters(in: .whitespaces)
      let value = line[line.index(after: equals)...].trimmingCharacters(in: .whitespaces)
      switch key {
      case "command": result[current]?["command"] = string(value)
      case "args": result[current]?["args"] = stringArray(value)
      case "enabled": result[current]?["enabled"] = value.hasPrefix("false") ? false : true
      default: break
      }
    }
    return result
  }

  /// `[mcp_servers.name]` or `[mcp_servers."name"]`; nil for any other table
  /// (including the server's own sub-tables such as `.env`).
  static func serverName(header: String) -> String? {
    guard header.hasPrefix("[mcp_servers."), !header.hasPrefix("[["),
      let close = header.lastIndex(of: "]")
    else { return nil }
    var name = String(header[header.index(header.startIndex, offsetBy: 13)..<close])
      .trimmingCharacters(in: .whitespaces)
    if name.hasPrefix("\""), name.hasSuffix("\""), name.count >= 2 {
      name = String(name.dropFirst().dropLast())
      return name.contains("\"") ? nil : name
    }
    return name.contains(".") || name.isEmpty ? nil : name
  }

  /// A basic ("…", JSON-compatible escapes) or literal ('…') string.
  static func string(_ value: String) -> String? {
    if value.hasPrefix("'") {
      let body = value.dropFirst()
      guard let end = body.firstIndex(of: "'") else { return nil }
      return String(body[..<end])
    }
    guard value.hasPrefix("\"") else { return nil }
    var end = value.index(after: value.startIndex)
    var escaped = false
    while end < value.endIndex {
      let character = value[end]
      if escaped { escaped = false } else if character == "\\" { escaped = true } else if character == "\"" { break }
      end = value.index(after: end)
    }
    guard end < value.endIndex else { return nil }
    let literal = String(value[value.startIndex...end])
    return (try? JSONSerialization.jsonObject(with: Data(literal.utf8), options: .fragmentsAllowed))
      as? String
  }

  /// A one-line array of strings; nil for anything else (the panel then
  /// treats the entry as outdated, and connecting rewrites it).
  static func stringArray(_ value: String) -> [String]? {
    guard value.hasPrefix("["), let close = value.lastIndex(of: "]") else { return nil }
    let body = value[value.index(after: value.startIndex)..<close]
      .replacingOccurrences(of: "'", with: "\"")
    let json = "[\(body.trimmingCharacters(in: CharacterSet(charactersIn: " ,")))]"
    return (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String]
  }
}

/// Output a child process writes, collected from the pipe's reader thread.
final class OutputBuffer {
  private let lock = NSLock()
  private var data = Data()
  private let ended = DispatchSemaphore(value: 0)

  func receive(_ chunk: Data) {
    if chunk.isEmpty {
      ended.signal()
      return
    }
    lock.lock()
    data.append(chunk)
    lock.unlock()
  }

  func waitForEnd(seconds: TimeInterval) { _ = ended.wait(timeout: .now() + seconds) }

  var text: String {
    lock.lock()
    defer { lock.unlock() }
    return String(decoding: data, as: UTF8.self)
  }
}

/// Finds and runs the agents' command-line tools. The helper starts from
/// LaunchServices with a bare PATH, so it asks the user's login shell for
/// theirs and adds the folders installers commonly use.
enum CommandLineTools {
  private static let lock = NSLock()
  private static var cachedPath: String?

  static var searchPath: String {
    lock.lock()
    defer { lock.unlock() }
    if let cachedPath { return cachedPath }
    var directories: [String] = []
    if let shellPath = loginShellPath() {
      directories += shellPath.split(separator: ":").map(String.init)
    }
    directories += [
      Home.path(".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", Home.path(".kimi-code/bin"),
      Home.path(".claude/local"), Home.path(".npm-global/bin"), Home.path(".bun/bin"),
      Home.path(".volta/bin"), "/usr/bin", "/bin",
    ]
    var seen = Set<String>()
    let path = directories.filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: ":")
    cachedPath = path
    return path
  }

  static func find(_ name: String) -> String? {
    for directory in searchPath.split(separator: ":") {
      let candidate = "\(directory)/\(name)"
      if FileManager.default.isExecutableFile(atPath: candidate) { return candidate }
    }
    return nil
  }

  private static func loginShellPath() -> String? {
    let shell = ProcessInfo.processInfo.environment["SHELL"].flatMap { $0.isEmpty ? nil : $0 }
      ?? String(cString: getpwuid(getuid()).pointee.pw_shell)
    let marker = "__codex_deck_path__"
    guard
      let result = try? run(
        shell, ["-l", "-c", "printf '\(marker)%s\(marker)' \"$PATH\""], environment: [:],
        timeout: 8, usePath: false),
      let start = result.output.range(of: marker),
      let end = result.output.range(of: marker, range: start.upperBound..<result.output.endIndex)
    else { return nil }
    return String(result.output[start.upperBound..<end.lowerBound])
  }

  /// Runs a program and returns its exit status and combined output.
  static func run(
    _ executable: String, _ arguments: [String], environment overrides: [String: String?],
    timeout: TimeInterval = 60, usePath: Bool = true
  ) throws -> (status: Int32, output: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    var environment = ProcessInfo.processInfo.environment
    if usePath { environment["PATH"] = searchPath }
    for (key, value) in overrides { environment[key] = value }
    process.environment = environment
    process.currentDirectoryURL = Home.url
    process.standardInput = FileHandle.nullDevice
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    let collected = OutputBuffer()
    pipe.fileHandleForReading.readabilityHandler = { handle in
      let chunk = handle.availableData
      if chunk.isEmpty { handle.readabilityHandler = nil }
      collected.receive(chunk)
    }
    let finished = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in finished.signal() }
    defer { pipe.fileHandleForReading.readabilityHandler = nil }
    try process.run()
    if finished.wait(timeout: .now() + timeout) == .timedOut {
      process.terminate()
      throw HelperError(
        "timeout", "\(URL(fileURLWithPath: executable).lastPathComponent) did not finish in time.")
    }
    // A child the tool left running may hold the pipe open: keep what came.
    collected.waitForEnd(seconds: 2)
    return (process.terminationStatus, collected.text)
  }
}
