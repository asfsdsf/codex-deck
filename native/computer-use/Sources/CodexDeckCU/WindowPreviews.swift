import AppKit
import CoreMedia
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
    // A preview follows its window's size by itself, so it is only replaced
    // when the surface now points at another window.
    if let preview = previews[key], preview.windowNumber == number {
      preview.refresh(title)
      return
    }
    previews.removeValue(forKey: key)?.stop()
    let preview = WindowPreview(size: frame.size, number: number, slot: previews.count) { [weak self] dismissed in
      self?.list.remove(key, byUser: dismissed)
      self?.previews.removeValue(forKey: key)?.stop()
    }
    previews[key] = preview
    preview.refresh(title)
    preview.start(pid: pid)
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

/// Sizes for a preview. ScreenCaptureKit never scales a window up to fill the
/// stream: a window that shrinks, or one on a display with fewer pixels per
/// point than the stream assumed, stays in the top-left corner, and a larger
/// one is fitted in. Black fills the rest. Each frame says where the window
/// is, so the preview shows only that part and resizes the stream and the
/// panel to match.
enum PreviewGeometry {
  /// Panel content size for a window, before the user resizes the panel.
  static func panelSize(for source: CGSize, in area: CGRect) -> CGSize {
    let scale = min(360 / max(source.width, source.height), area.height * 0.45 / source.height)
    return CGSize(width: max(140, source.width * scale), height: max(90, source.height * scale))
  }

  /// Stream output in pixels: the display's pixels per point (at most 2), and
  /// at most 1080 on the longer side.
  static func streamSize(for source: CGSize, pixelScale: CGFloat) -> (width: Int, height: Int) {
    let scale = min(max(1, min(2, pixelScale)), 1080 / max(source.width, source.height))
    return (max(2, Int(source.width * scale)), max(2, Int(source.height * scale)))
  }

  struct Content: Equatable {
    /// The window's current size in points.
    var window: CGSize
    /// The part of the buffer the window fills, as fractions with a top-left origin.
    var crop: CGRect
  }

  /// `rect` is SCStreamFrameInfo.contentRect, in points of a buffer with
  /// `scaleFactor` pixels per point; the window is drawn at `contentScale`.
  static func content(rect: CGRect, contentScale: CGFloat, scaleFactor: CGFloat, buffer: CGSize) -> Content? {
    guard rect.width > 0, rect.height > 0, contentScale > 0, scaleFactor > 0,
          buffer.width > 0, buffer.height > 0 else { return nil }
    let pixels = CGRect(x: rect.minX * scaleFactor, y: rect.minY * scaleFactor,
                        width: rect.width * scaleFactor, height: rect.height * scaleFactor)
    let crop = CGRect(x: pixels.minX / buffer.width, y: pixels.minY / buffer.height,
                      width: pixels.width / buffer.width, height: pixels.height / buffer.height)
      .intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
    guard !crop.isNull, crop.width > 0, crop.height > 0 else { return nil }
    return Content(window: CGSize(width: rect.width / contentScale, height: rect.height / contentScale), crop: crop)
  }

  /// A panel frame of `size` that keeps the bottom-right corner of `current`
  /// (previews open in the bottom-right corner of the screen) and stays inside `area`.
  static func frame(size: CGSize, keepingBottomRightOf current: CGRect, in area: CGRect) -> CGRect {
    var frame = CGRect(x: current.maxX - size.width, y: current.minY, width: size.width, height: size.height)
    frame.origin.x = max(area.minX, min(frame.origin.x, area.maxX - frame.width))
    frame.origin.y = max(area.minY, min(frame.origin.y, area.maxY - frame.height))
    return frame
  }

  /// Whether two window sizes differ by a point or more.
  static func differs(_ a: CGSize, _ b: CGSize) -> Bool {
    abs(a.width - b.width) >= 1 || abs(a.height - b.height) >= 1
  }
}

/// ScreenCaptureKit produces a stream for one exact window. Frames are only
/// shown in the local panel, never encoded into MCP responses.
private final class WindowPreview: NSObject, NSWindowDelegate, SCStreamDelegate, SCStreamOutput {
  private let panel: PreviewPanel
  private let view: PreviewView
  private let display = CALayer()
  private let close: (Bool) -> Void
  private var stream: SCStream?
  private var expiry: DispatchWorkItem?
  private var stopped = false
  /// The window size the stream and the panel are set up for.
  private var sourceSize: CGSize
  /// Panel content size for `sourceSize` before the user resized the panel.
  private var baseSize: CGSize
  /// Pixels per point of the display the window is on.
  private var pixelScale: CGFloat = 2
  private var pending: (size: CGSize, scale: CGFloat)?
  private var resize: DispatchWorkItem?
  let windowNumber: CGWindowID

  init(size: CGSize, number: CGWindowID, slot: Int, close: @escaping (Bool) -> Void) {
    self.close = close
    sourceSize = size
    windowNumber = number
    let area = NSScreen.main?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1024, height: 768)
    baseSize = PreviewGeometry.panelSize(for: size, in: area)
    let width = baseSize.width, height = baseSize.height
    let offset = CGFloat(slot) * 36
    panel = PreviewPanel(contentRect: NSRect(x: area.maxX - width - 18 - offset, y: area.minY + 18 + offset,
                                             width: width, height: height),
                         styleMask: [.nonactivatingPanel, .titled, .closable, .resizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
    view = PreviewView(frame: NSRect(x: 0, y: 0, width: width, height: height), video: display)
    super.init()
    panel.delegate = self
    // No title bar: the video fills the window. The titled frame still gives
    // edge resizing, rounded corners and a shadow.
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    panel.titlebarSeparatorStyle = .none
    for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
      panel.standardWindowButton(button)?.isHidden = true
    }
    panel.isReleasedWhenClosed = false
    panel.level = .floating
    panel.isMovableByWindowBackground = true
    panel.hidesOnDeactivate = false
    panel.sharingType = .none
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    setSizeLimits()
    display.contentsGravity = .resizeAspect
    // Frames replace each other; no cross-fades.
    display.actions = ["contents": NSNull(), "contentsRect": NSNull(), "bounds": NSNull(), "position": NSNull()]
    view.onClose = { [weak self] in self?.panel.close() }
    view.onZoom = { [weak self] in self?.toggleSize() }
    panel.onZoom = view.onZoom
    panel.contentView = view
  }

  func refresh(_ title: String) {
    panel.title = title
    expiry?.cancel()
    let task = DispatchWorkItem { [weak self] in self?.close(false) }
    expiry = task
    DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: task)
  }

  private static func configuration(for size: CGSize, pixelScale: CGFloat) -> SCStreamConfiguration {
    let config = SCStreamConfiguration()
    let output = PreviewGeometry.streamSize(for: size, pixelScale: pixelScale)
    config.width = output.width
    config.height = output.height
    config.minimumFrameInterval = CMTime(value: 1, timescale: 15)
    config.queueDepth = 3
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    return config
  }

  func start(pid: pid_t) {
    Task { @MainActor [weak self] in
      guard let self else { return }
      do {
        let source = try await Capture.window(pid: pid, number: windowNumber)
        guard !stopped else { return }
        // Set up for the size the window has now, which may differ from the
        // one the preview opened with.
        if PreviewGeometry.differs(source.frame.size, sourceSize) { fit(source.frame.size) }
        let filter = SCContentFilter(desktopIndependentWindow: source)
        pixelScale = CGFloat(filter.pointPixelScale)
        let capture = SCStream(filter: filter, configuration: Self.configuration(for: sourceSize, pixelScale: pixelScale),
                               delegate: self)
        try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: .main)
        stream = capture
        try await capture.startCapture()
        if stopped { try? await capture.stopCapture(); return }
        panel.orderFrontRegardless()
        view.syncHover()
      } catch {
        if !stopped { Log.write("Preview unavailable: \(error.localizedDescription)"); close(false) }
      }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard !stopped, type == .screen, sample.isValid, let buffer = sample.imageBuffer,
          let surface = CVPixelBufferGetIOSurface(buffer)?.takeUnretainedValue() else { return }
    let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
      as? [[SCStreamFrameInfo: Any]])?.first ?? [:]
    if let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) != .complete { return }
    var crop = CGRect(x: 0, y: 0, width: 1, height: 1)
    if let dictionary = info[.contentRect] as? NSDictionary,
       let rect = CGRect(dictionaryRepresentation: dictionary as CFDictionary),
       let contentScale = info[.contentScale] as? CGFloat,
       let scaleFactor = info[.scaleFactor] as? CGFloat,
       let content = PreviewGeometry.content(
         rect: rect, contentScale: contentScale, scaleFactor: scaleFactor,
         buffer: CGSize(width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer))) {
      crop = content.crop
      follow(content.window, pixelScale: scaleFactor)
    }
    // Layer contents use a bottom-left origin.
    display.contents = surface
    display.contentsRect = CGRect(x: crop.minX, y: 1 - crop.maxY, width: crop.width, height: crop.height)
  }

  /// Waits for the window to stop changing size (a live resize sends one per
  /// frame) or display, then resizes the stream and the panel.
  private func follow(_ size: CGSize, pixelScale scale: CGFloat) {
    let target = pending ?? (sourceSize, pixelScale)
    guard PreviewGeometry.differs(size, target.size) || scale != target.scale else { return }
    pending = (size, scale)
    resize?.cancel()
    let task = DispatchWorkItem { [weak self] in
      guard let self, !self.stopped else { return }
      self.pending = nil
      let resized = PreviewGeometry.differs(size, self.sourceSize)
      guard resized || scale != self.pixelScale else { return }
      if resized { self.fit(size) }
      self.pixelScale = scale
      self.stream?.updateConfiguration(Self.configuration(for: size, pixelScale: scale)) { error in
        if let error { Log.write("Preview resize failed: \(error.localizedDescription)") }
      }
    }
    resize = task
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.2, execute: task)
  }

  private var area: CGRect {
    (panel.screen ?? NSScreen.main)?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1024, height: 768)
  }

  /// How much larger than its opening size the user made the panel.
  private var zoom: CGFloat { view.bounds.width / max(baseSize.width, 1) }

  /// Gives the panel the window's new shape at the user's zoom.
  private func fit(_ size: CGSize) {
    let kept = min(2, max(0.65, zoom))
    sourceSize = size
    baseSize = PreviewGeometry.panelSize(for: size, in: area)
    setSizeLimits()
    setZoom(kept, animate: false)
  }

  /// The enlarge/shrink control (and a double click): twice the opening
  /// size, or back to it.
  private func toggleSize() {
    setZoom(zoom > 1.25 ? 1 : 2, animate: true)
  }

  private func setZoom(_ zoom: CGFloat, animate: Bool) {
    let content = NSRect(x: 0, y: 0, width: (baseSize.width * zoom).rounded(), height: (baseSize.height * zoom).rounded())
    let size = panel.frameRect(forContentRect: content).size
    panel.setFrame(PreviewGeometry.frame(size: size, keepingBottomRightOf: panel.frame, in: area),
                   display: true, animate: animate)
  }

  func windowDidResize(_ notification: Notification) {
    view.showEnlarged(zoom > 1.25)
  }

  private func setSizeLimits() {
    panel.contentAspectRatio = baseSize
    panel.contentMinSize = NSSize(width: baseSize.width * 0.65, height: baseSize.height * 0.65)
    panel.contentMaxSize = NSSize(width: baseSize.width * 2, height: baseSize.height * 2)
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
    resize?.cancel()
    panel.delegate = nil
    panel.orderOut(nil)
    if let stream {
      try? stream.removeStreamOutput(self, type: .screen)
      stream.stopCapture { _ in }
      self.stream = nil
    }
  }
}

/// The preview's window. It never becomes key, so clicking or dragging it
/// leaves the keyboard with the app the user is in. Zoom (a double click on
/// the top edge, as in a title bar) enlarges or shrinks it.
private final class PreviewPanel: NSPanel {
  var onZoom: (() -> Void)?
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
  override func zoom(_ sender: Any?) { onZoom?() }
}

/// The video with controls that appear while the pointer is over it, as in
/// Picture in Picture: close at the top left, enlarge or shrink at the top
/// right, white glyphs without a background. Dragging anywhere else moves
/// the window, and a double click enlarges or shrinks it.
private final class PreviewView: NSView {
  private let closeButton = PreviewButton(symbol: "xmark", label: "Close preview")
  private let zoomButton = PreviewButton(symbol: "arrow.up.left.and.arrow.down.right", label: "Enlarge preview")
  var onClose: (() -> Void)?
  var onZoom: (() -> Void)?

  init(frame: NSRect, video layer: CALayer) {
    super.init(frame: frame)
    wantsLayer = true
    let video = PreviewVideo(frame: bounds)
    video.autoresizingMask = [.width, .height]
    video.layer = layer
    video.wantsLayer = true
    addSubview(video)
    let inset: CGFloat = 4, size = closeButton.frame.size
    closeButton.frame.origin = CGPoint(x: inset, y: bounds.height - inset - size.height)
    closeButton.autoresizingMask = [.maxXMargin, .minYMargin]
    zoomButton.frame.origin = CGPoint(x: bounds.width - inset - size.width, y: bounds.height - inset - size.height)
    zoomButton.autoresizingMask = [.minXMargin, .minYMargin]
    closeButton.target = self
    closeButton.action = #selector(closeClicked)
    zoomButton.target = self
    zoomButton.action = #selector(zoomClicked)
    for button in [closeButton, zoomButton] {
      button.alphaValue = 0
      addSubview(button)
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  @objc private func closeClicked() { onClose?() }
  @objc private func zoomClicked() { onZoom?() }

  func showEnlarged(_ enlarged: Bool) {
    zoomButton.setSymbol(enlarged ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                         label: enlarged ? "Shrink preview" : "Enlarge preview")
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                   owner: self))
  }

  override func mouseEntered(with event: NSEvent) { setControlsVisible(true) }
  override func mouseExited(with event: NSEvent) { setControlsVisible(false) }

  /// For a window that appears under the pointer, which sends no mouseEntered.
  func syncHover() {
    guard let window else { return }
    setControlsVisible(window.frame.contains(NSEvent.mouseLocation))
  }

  private func setControlsVisible(_ visible: Bool) {
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.15
      for button in [closeButton, zoomButton] { button.animator().alphaValue = visible ? 1 : 0 }
    }
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }

  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2 { onZoom?() } else { window?.performDrag(with: event) }
  }
}

/// Shows the frames; mouse events go to the PreviewView behind it.
private final class PreviewVideo: NSView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

/// A bare white glyph with a soft shadow, so it reads on light and dark video.
private final class PreviewButton: NSButton {
  init(symbol: String, label: String) {
    super.init(frame: NSRect(x: 0, y: 0, width: 28, height: 28))
    isBordered = false
    imagePosition = .imageOnly
    contentTintColor = .white
    wantsLayer = true
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.7)
    shadow.shadowBlurRadius = 3
    shadow.shadowOffset = .zero
    self.shadow = shadow
    setSymbol(symbol, label: label)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func setSymbol(_ symbol: String, label: String) {
    image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)?
      .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 14, weight: .bold))
    toolTip = label
    setAccessibilityLabel(label)
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  /// Hidden controls (the pointer is elsewhere) take no clicks.
  override func hitTest(_ point: NSPoint) -> NSView? { alphaValue > 0 ? super.hitTest(point) : nil }
}
