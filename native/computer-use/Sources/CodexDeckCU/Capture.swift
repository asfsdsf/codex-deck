import AppKit
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// Screenshots through ScreenCaptureKit. Window captures include only that
/// window (occluded windows too), so the cursor overlay never shows up.
enum Capture {
  struct Shot {
    var jpeg: Data
    var mapping: ImageMapping
  }

  /// Longest side of the image the model receives.
  static let maxLongSide: CGFloat = 1440

  static func scaleFactor(for rect: CGRect) -> CGFloat {
    let primaryHeight = NSScreen.screens.first?.frame.height ?? 0
    // Screen frames are bottom-left based; convert the rect's centre.
    let center = CGPoint(x: rect.midX, y: primaryHeight - rect.midY)
    let screen = NSScreen.screens.first { $0.frame.contains(center) } ?? NSScreen.main
    return screen?.backingScaleFactor ?? 2
  }

  static func shareable() async throws -> SCShareableContent {
    do {
      return try await SCShareableContent.excludingDesktopWindows(
        true, onScreenWindowsOnly: true)
    } catch {
      throw HelperError(
        "permission-required",
        "Screen Recording is not allowed for \(HelperInfo.displayName) (\(error.localizedDescription)).")
    }
  }

  /// The on-screen window of `pid` closest to `frame` (the AX window), else its largest.
  static func window(pid: pid_t, near frame: CGRect?, in content: SCShareableContent) -> SCWindow? {
    let candidates = content.windows.filter {
      $0.owningApplication?.processID == pid && $0.isOnScreen && $0.windowLayer == 0
        && $0.frame.width > 40 && $0.frame.height > 40
    }
    if let frame {
      return candidates.min {
        distance($0.frame, frame) < distance($1.frame, frame)
      }
    }
    return candidates.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
  }

  private static func distance(_ a: CGRect, _ b: CGRect) -> CGFloat {
    abs(a.minX - b.minX) + abs(a.minY - b.minY) + abs(a.width - b.width) + abs(a.height - b.height)
  }

  static func captureWindow(pid: pid_t, near frame: CGRect?) async throws -> Shot? {
    let content = try await shareable()
    guard let window = window(pid: pid, near: frame, in: content) else { return nil }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let configuration = SCStreamConfiguration()
    let scale = scaleFactor(for: window.frame)
    configuration.width = max(1, Int(window.frame.width * scale))
    configuration.height = max(1, Int(window.frame.height * scale))
    configuration.showsCursor = false
    configuration.ignoreShadowsSingleWindow = true
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: filter, configuration: configuration)
    return encode(image, origin: window.frame.origin, pointSize: window.frame.size, windowID: window.windowID)
  }

  /// The whole display that contains `point` (or the main display), without our overlay.
  static func captureDisplay(containing point: CGPoint?) async throws -> Shot {
    let content = try await shareable()
    let display =
      content.displays.first { display in
        guard let point else { return false }
        return display.frame.contains(point)
      } ?? content.displays.first
    guard let display else { throw HelperError("upstream", "No display to capture.") }
    let ownApps = content.applications.filter {
      $0.processID == ProcessInfo.processInfo.processIdentifier
    }
    let filter = SCContentFilter(display: display, excludingApplications: ownApps, exceptingWindows: [])
    let configuration = SCStreamConfiguration()
    let scale = scaleFactor(for: display.frame)
    configuration.width = Int(display.frame.width * scale)
    configuration.height = Int(display.frame.height * scale)
    configuration.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: filter, configuration: configuration)
    return encode(image, origin: display.frame.origin, pointSize: display.frame.size, windowID: nil)
  }

  static func encode(_ image: CGImage, origin: CGPoint, pointSize: CGSize, windowID: CGWindowID?)
    -> Shot
  {
    let longSide = CGFloat(max(image.width, image.height))
    let factor = min(1, maxLongSide / max(longSide, 1))
    let width = max(1, Int(CGFloat(image.width) * factor))
    let height = max(1, Int(CGFloat(image.height) * factor))
    var output = image
    if factor < 1,
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)
    {
      context.interpolationQuality = .high
      context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
      if let scaled = context.makeImage() { output = scaled }
    }
    let data = NSMutableData()
    if let destination = CGImageDestinationCreateWithData(
      data, UTType.jpeg.identifier as CFString, 1, nil)
    {
      CGImageDestinationAddImage(
        destination, output, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
      CGImageDestinationFinalize(destination)
    }
    let mapping = ImageMapping(
      origin: origin, scale: CGFloat(width) / max(pointSize.width, 1), width: width,
      height: height, windowID: windowID)
    return Shot(jpeg: data as Data, mapping: mapping)
  }
}
