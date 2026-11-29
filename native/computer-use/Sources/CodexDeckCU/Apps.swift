import AppKit

/// Finds apps by display name, bundle identifier, path or `pid:<n>`, and
/// launches them in the background when they are not running.
enum Apps {
  static var regular: [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter {
      $0.activationPolicy == .regular && !$0.isTerminated
    }
  }

  static func describe(_ app: NSRunningApplication) -> String {
    var parts = [app.localizedName ?? "Unknown"]
    if let bundle = app.bundleIdentifier { parts.append(bundle) }
    parts.append("pid \(app.processIdentifier)")
    var flags: [String] = []
    if app.isActive { flags.append("frontmost") }
    if app.isHidden { flags.append("hidden") }
    return parts.joined(separator: " — ") + (flags.isEmpty ? "" : " [\(flags.joined(separator: ", "))]")
  }

  private static func matches(_ app: NSRunningApplication, _ query: String) -> Bool {
    let lowered = query.lowercased()
    if let bundle = app.bundleIdentifier?.lowercased(), bundle == lowered { return true }
    if let name = app.localizedName?.lowercased(), name == lowered { return true }
    if let url = app.bundleURL {
      if url.path == query || url.path.lowercased() == lowered.replacingOccurrences(of: "/$", with: "", options: .regularExpression) {
        return true
      }
      if url.deletingPathExtension().lastPathComponent.lowercased() == lowered { return true }
    }
    if let executable = app.executableURL?.lastPathComponent.lowercased(), executable == lowered {
      return true
    }
    return false
  }

  static func running(_ query: String) -> NSRunningApplication? {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.lowercased().hasPrefix("pid:"), let pid = Int32(trimmed.dropFirst(4)) {
      return NSRunningApplication(processIdentifier: pid)
    }
    let candidates = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
    return candidates.first { $0.activationPolicy == .regular && matches($0, trimmed) }
      ?? candidates.first { matches($0, trimmed) }
  }

  static let searchDirectories: [URL] = {
    let fm = FileManager.default
    var directories = [
      URL(fileURLWithPath: "/Applications"),
      URL(fileURLWithPath: "/Applications/Utilities"),
      URL(fileURLWithPath: "/System/Applications"),
      URL(fileURLWithPath: "/System/Applications/Utilities"),
      URL(fileURLWithPath: "/System/Library/CoreServices"),
    ]
    directories.append(fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications"))
    return directories
  }()

  /// Installed `.app` bundles in the usual folders (one level deep).
  static func installed() -> [URL] {
    let fm = FileManager.default
    var seen = Set<String>()
    var result: [URL] = []
    for directory in searchDirectories {
      guard let items = try? fm.contentsOfDirectory(
        at: directory, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
      else { continue }
      for url in items where url.pathExtension == "app" {
        if seen.insert(url.path).inserted { result.append(url) }
      }
    }
    return result
  }

  static func bundleURL(for query: String) -> URL? {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.hasPrefix("/") {
      let url = URL(fileURLWithPath: trimmed)
      return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }
    if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: trimmed) {
      return url
    }
    let lowered = trimmed.lowercased()
    let wanted = lowered.hasSuffix(".app") ? lowered : "\(lowered).app"
    for url in installed() where url.lastPathComponent.lowercased() == wanted {
      return url
    }
    for url in installed() {
      if let bundle = Bundle(url: url),
        let name = (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName")
          ?? bundle.object(forInfoDictionaryKey: "CFBundleName")) as? String,
        name.lowercased() == lowered
      {
        return url
      }
    }
    return nil
  }

  /// The running app, launching it without bringing it to the front when needed.
  static func resolve(_ query: String, launch: Bool = true) throws -> NSRunningApplication {
    if let app = running(query) { return app }
    guard launch, let url = bundleURL(for: query) else {
      throw HelperError(
        "not-found",
        "No app named \"\(query)\" is running or installed. Call list_apps to see app names and bundle identifiers."
      )
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = false
    configuration.addsToRecentItems = false
    let app = try blocking {
      try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
    }
    // Give the app a moment to create its first window.
    let deadline = Date().addingTimeInterval(4)
    while Date() < deadline {
      if !app.isFinishedLaunching {
        Thread.sleep(forTimeInterval: 0.1)
        continue
      }
      let element = AXUIElementCreateApplication(app.processIdentifier)
      if AX.windows(of: element).isEmpty == false { break }
      Thread.sleep(forTimeInterval: 0.15)
    }
    return app
  }
}
