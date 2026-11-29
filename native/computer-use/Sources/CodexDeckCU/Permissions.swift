import AppKit
import ApplicationServices
import CoreGraphics

enum PermissionKind: String, CaseIterable {
  case accessibility
  case screenRecording = "screen-recording"

  var title: String {
    switch self {
    case .accessibility: return "Accessibility"
    case .screenRecording: return "Screen Recording"
    }
  }

  var summary: String {
    switch self {
    case .accessibility: return "Click, type and scroll in apps"
    case .screenRecording: return "See windows and take screenshots"
    }
  }

  /// The service name `tccutil` uses.
  var tccService: String {
    switch self {
    case .accessibility: return "Accessibility"
    case .screenRecording: return "ScreenCapture"
    }
  }

  var settingsURL: URL {
    switch self {
    case .accessibility:
      return URL(
        string:
          "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!
    case .screenRecording:
      return URL(
        string:
          "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
    }
  }
}

/// The macOS permissions of this app bundle. They belong to the helper, so it
/// does not matter which process launched Codex.
enum Permissions {
  static var accessibility: Bool { AXIsProcessTrusted() }
  static var screenRecording: Bool { CGPreflightScreenCaptureAccess() }

  static func isGranted(_ kind: PermissionKind) -> Bool {
    switch kind {
    case .accessibility: return accessibility
    case .screenRecording: return screenRecording
    }
  }

  static var snapshot: JSONObject {
    ["accessibility": accessibility, "screenRecording": screenRecording]
  }

  /// Registers the app in the list (and shows macOS's own prompt the first time).
  static func register(_ kind: PermissionKind) {
    switch kind {
    case .accessibility:
      let options =
        [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
      _ = AXIsProcessTrustedWithOptions(options)
    case .screenRecording:
      _ = CGRequestScreenCaptureAccess()
    }
  }

  /// Removes this app's own entry from a permission list. The app is signed ad
  /// hoc, so every build has a new signature: an entry left by an earlier
  /// build stays switched on in System Settings but no longer matches, and
  /// macOS keeps it when the new build is dragged in. Removing it lets the
  /// current build be added afresh. Only this bundle's entry is touched.
  @discardableResult
  static func reset(_ kind: PermissionKind) -> Bool {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
    process.arguments = ["reset", kind.tccService, HelperInfo.bundleIdentifier]
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    do {
      try process.run()
      process.waitUntilExit()
      return process.terminationStatus == 0
    } catch {
      return false
    }
  }

  static func openSettings(_ kind: PermissionKind) {
    NSWorkspace.shared.open(kind.settingsURL)
  }

  static func require(_ kind: PermissionKind) throws {
    guard isGranted(kind) else {
      throw HelperError(
        "permission-required",
        "\(HelperInfo.displayName) needs the \(kind.title) permission. Open Codex Deck → Settings → Computer use, or run `codex-deck-cu guide`, and allow it in System Settings."
      )
    }
  }
}
