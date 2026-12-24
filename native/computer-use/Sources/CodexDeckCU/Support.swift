import Foundation
import Security

/// Version of the helper; Codex Deck compares it with the source it ships.
enum HelperInfo {
  static let version = "2.0.0"
  static let bundleIdentifier = "dev.codexdeck.computer-use"
  static let displayName = "Codex Deck Computer Use"

  /// How this copy is signed: "local" (a certificate, so macOS permissions
  /// carry over to later builds signed with it) or "adhoc" (this build only).
  static let signing: String = {
    var code: SecCode?
    var staticCode: SecStaticCode?
    var information: CFDictionary?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
      SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
      SecCodeCopySigningInformation(
        staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information)
        == errSecSuccess,
      let details = information as? [String: Any]
    else { return "unknown" }
    let certificates = details[kSecCodeInfoCertificates as String] as? [Any] ?? []
    return certificates.isEmpty ? "adhoc" : "local"
  }()
}

/// Files the helper keeps under ~/Library/Application Support/Codex Deck/Computer Use.
enum Paths {
  static let supportDirectory: URL = {
    let base = FileManager.default.urls(
      for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let directory = base.appendingPathComponent(
      "Codex Deck/Computer Use", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
    return directory
  }()

  static var socket: String {
    ProcessInfo.processInfo.environment["CODEX_DECK_CU_SOCKET"]
      ?? supportDirectory.appendingPathComponent("service.sock").path
  }
  static var settings: URL { supportDirectory.appendingPathComponent("settings.json") }
  static var log: URL { supportDirectory.appendingPathComponent("service.log") }
}

/// Errors carry a code the MCP layer and Codex Deck can act on.
struct HelperError: Error, CustomStringConvertible {
  let code: String
  let message: String
  init(_ code: String, _ message: String) {
    self.code = code
    self.message = message
  }
  var description: String { message }
}

/// User switches, shared with the control panel and Codex Deck.
struct HelperSettings: Codable, Equatable {
  /// Whether Codex may act in desktop apps.
  var computerUse: Bool = true
  /// Whether Codex may act in the browser (read by the browser bridge).
  var browser: Bool = true
  /// Show the cursor overlay while Codex acts.
  var showCursor: Bool = true
  /// The built browser extension folder, for the "Set up" button.
  var extensionDirectory: String?
  /// The Codex Deck page to open from the panel's Settings button.
  var deckURL: String?

  var livePreviews: Bool?
  var previewsEnabled: Bool { computerUse && livePreviews != false }
  var idleChecks: IdleChecks? // Optional for settings written by older helpers.

  static func load() -> HelperSettings {
    guard let data = try? Data(contentsOf: Paths.settings),
      let settings = try? JSONDecoder().decode(HelperSettings.self, from: data)
    else { return HelperSettings() }
    return settings
  }

  func save() {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    guard let data = try? encoder.encode(self) else { return }
    try? data.write(to: Paths.settings, options: .atomic)
  }
}

typealias JSONObject = [String: Any]

enum JSON {
  static func encode(_ value: Any) -> Data {
    (try? JSONSerialization.data(
      withJSONObject: value, options: [.withoutEscapingSlashes])) ?? Data("{}".utf8)
  }

  static func decodeObject(_ data: Data) -> JSONObject? {
    (try? JSONSerialization.jsonObject(with: data)) as? JSONObject
  }

  static func string(_ value: Any) -> String {
    String(decoding: encode(value), as: UTF8.self)
  }
}

/// Small accessors for tool arguments.
extension Dictionary where Key == String, Value == Any {
  func string(_ key: String) -> String? {
    guard let value = self[key] as? String else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : value
  }
  func int(_ key: String) -> Int? {
    if let value = self[key] as? Int { return value }
    if let value = self[key] as? Double { return Int(exactly: value) }
    if let value = self[key] as? NSNumber { return value.intValue }
    if let value = self[key] as? String { return Int(value) }
    return nil
  }
  func double(_ key: String) -> Double? {
    if let value = self[key] as? Double { return value }
    if let value = self[key] as? Int { return Double(value) }
    if let value = self[key] as? NSNumber { return value.doubleValue }
    if let value = self[key] as? String { return Double(value) }
    return nil
  }
  func bool(_ key: String) -> Bool? {
    if let value = self[key] as? Bool { return value }
    if let value = self[key] as? NSNumber { return value.boolValue }
    if let value = self[key] as? String { return ["true", "1", "yes"].contains(value.lowercased()) }
    return nil
  }
  func requireString(_ key: String) throws -> String {
    guard let value = string(key) else {
      throw HelperError("invalid-input", "\(key) is required.")
    }
    return value
  }
}

enum Log {
  private static let queue = DispatchQueue(label: "codex-deck-cu.log")
  static func write(_ message: String) {
    let line = "\(ISO8601DateFormatter().string(from: Date())) \(message)\n"
    queue.async {
      guard let data = line.data(using: .utf8) else { return }
      if let handle = try? FileHandle(forWritingTo: Paths.log) {
        handle.seekToEndOfFile()
        handle.write(data)
        try? handle.close()
      } else {
        try? data.write(to: Paths.log)
      }
    }
  }
}

/// Runs an async operation from a background thread and waits for it.
func blocking<T>(_ operation: @escaping () async throws -> T) throws -> T {
  let semaphore = DispatchSemaphore(value: 0)
  var result: Result<T, Error>!
  Task.detached {
    do { result = .success(try await operation()) } catch { result = .failure(error) }
    semaphore.signal()
  }
  semaphore.wait()
  return try result.get()
}

/// Runs a closure on the main thread and returns its value.
func onMain<T>(_ work: () throws -> T) rethrows -> T {
  if Thread.isMainThread { return try work() }
  return try DispatchQueue.main.sync(execute: work)
}

extension Dictionary where Key == String, Value == Any {
  func integer(_ key: String, default fallback: Int, range: ClosedRange<Int>) throws -> Int {
    guard let raw = self[key] else { return fallback }
    guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      let value = Int(exactly: number.doubleValue), range.contains(value)
    else { throw HelperError("invalid-input", "\(key) must be an integer in \(range).") }
    return value
  }
}
