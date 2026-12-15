import AppKit
import AVFoundation
import ScreenCaptureKit

struct PreviewKey: Hashable {
  let connection: UUID
  let surface: String
}

/// Window close is sticky for this client. Automatic expiry allows a later
/// operation to reopen the preview. All state is managed on the main queue.
struct PreviewList {
  private(set) var recent: [PreviewKey] = []
  private var dismissed: Set<PreviewKey> = []

  mutating func touch(_ key: PreviewKey) -> Bool {
    guard !dismissed.contains(key) else { return false }
    recent.removeAll { $0 == key }
    recent.append(key)
    if recent.count > 3 { recent.removeFirst() }
    return true
  }

  mutating func remove(_ key: PreviewKey, byUser: Bool = false) {
    recent.removeAll { $0 == key }
    if byUser { dismissed.insert(key) }
  }

  mutating func disconnect(_ connection: UUID) {
    recent.removeAll { $0.connection == connection }
    dismissed = dismissed.filter { $0.connection != connection }
  }
}

final class WindowPreviews {
  static let shared = WindowPreviews()
  private var list = PreviewList()
  private var previews: [PreviewKey: WindowPreview] = [:]

  func observe(_ key: PreviewKey, pid: pid_t, number: CGWindowID, frame: CGRect, title: String) {
    dispatchPrecondition(condition: .onQueue(.main))
    let settings = HelperSettings.load()
    guard settings.previewsEnabled, pid != getpid(), frame.width >= 80, frame.height >= 80,
          Permissions.screenRecording, !Overlay.shared.isStopped, list.touch(key) else { return }
    prune()
    if let preview = previews[key], preview.sourceSize == frame.size {
      preview.refresh(title)
      return
    }
    previews.removeValue(forKey: key)?.stop()
    let preview = WindowPreview(size: frame.size, slot: previews.count) { [weak self] dismissed in
      self?.list.remove(key, byUser: dismissed)
      self?.previews.removeValue(forKey: key)?.stop()
    }
    previews[key] = preview
    preview.refresh(title)
    preview.start(pid: pid, number: number)
  }

  func disconnect(_ connection: UUID) {
    list.disconnect(connection)
    prune()
  }

  func clear() {
    list = PreviewList()
    prune()
  }

  private func prune() {
    for key in Array(previews.keys) where !list.recent.contains(key) {
      previews.removeValue(forKey: key)?.stop()
    }
  }
}

/// ScreenCaptureKit produces a stream for one exact window. Frames are only
/// enqueued into the local display layer, never encoded into MCP responses.
private final class WindowPreview: NSObject, NSWindowDelegate, SCStreamDelegate, SCStreamOutput {
  private let panel: NSPanel
  private let display = AVSampleBufferDisplayLayer()
  private let close: (Bool) -> Void
  private var stream: SCStream?
  private var expiry: DispatchWorkItem?
  private var stopped = false
  let sourceSize: CGSize

  init(size: CGSize, slot: Int, close: @escaping (Bool) -> Void) {
    self.close = close
    sourceSize = size
    let area = NSScreen.main?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1024, height: 768)
    let scale = min(360 / max(size.width, size.height), area.height * 0.45 / size.height)
    let width = max(140, size.width * scale), height = max(90, size.height * scale)
    let offset = CGFloat(slot) * 36
    panel = NSPanel(contentRect: NSRect(x: area.maxX - width - 18 - offset, y: area.minY + 18 + offset,
                                       width: width, height: height),
                    styleMask: [.nonactivatingPanel, .titled, .closable, .resizable], backing: .buffered, defer: false)
    super.init()
    panel.delegate = self
    panel.isReleasedWhenClosed = false
    panel.level = .floating
    panel.isMovableByWindowBackground = true
    panel.hidesOnDeactivate = false
    panel.sharingType = .none
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    panel.contentAspectRatio = NSSize(width: width, height: height)
    panel.contentMinSize = NSSize(width: width * 0.65, height: height * 0.65)
    panel.contentMaxSize = NSSize(width: width * 2, height: height * 2)
    let view = NSView(frame: NSRect(x: 0, y: 0, width: width, height: height))
    display.videoGravity = .resizeAspect
    view.layer = display
    view.wantsLayer = true
    panel.contentView = view
  }

  func refresh(_ title: String) {
    panel.title = title
    expiry?.cancel()
    let task = DispatchWorkItem { [weak self] in self?.close(false) }
    expiry = task
    DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: task)
  }

  func start(pid: pid_t, number: CGWindowID) {
    Task { @MainActor [weak self] in
      guard let self else { return }
      do {
        let source = try await Capture.window(pid: pid, number: number)
        guard !stopped else { return }
        let config = SCStreamConfiguration()
        let scale = min(2, 1080 / max(source.frame.width, source.frame.height))
        config.width = max(2, Int(source.frame.width * scale))
        config.height = max(2, Int(source.frame.height * scale))
        config.minimumFrameInterval = CMTime(value: 1, timescale: 15)
        config.queueDepth = 3
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        let capture = SCStream(filter: SCContentFilter(desktopIndependentWindow: source),
                               configuration: config, delegate: self)
        try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: .main)
        stream = capture
        try await capture.startCapture()
        if stopped { try? await capture.stopCapture(); return }
        panel.orderFrontRegardless()
      } catch {
        if !stopped { Log.write("Preview unavailable: \(error.localizedDescription)"); close(false) }
      }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard !stopped, type == .screen, sample.isValid, sample.imageBuffer != nil else { return }
    let renderer = display.sampleBufferRenderer
    if renderer.status == .failed { renderer.flush() }
    guard renderer.isReadyForMoreMediaData else { return }
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true) as? [NSMutableDictionary] {
      attachments.first?[kCMSampleAttachmentKey_DisplayImmediately] = true
    }
    renderer.enqueue(sample)
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.stopped else { return }
      self.close(false)
    }
  }

  func windowWillClose(_ notification: Notification) {
    if !stopped { close(true) }
  }

  func stop() {
    stopped = true
    expiry?.cancel()
    panel.delegate = nil
    panel.orderOut(nil)
    if let stream {
      try? stream.removeStreamOutput(self, type: .screen)
      stream.stopCapture { _ in }
      self.stream = nil
    }
  }
}
