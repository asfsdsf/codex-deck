import AppKit
import QuartzCore

enum StopMatch {
  static func shouldStop(
    keyCode: UInt16,
    modifiers: NSEvent.ModifierFlags,
    sourcePid: Int64?,
    selfPid: pid_t,
    bannerVisible: Bool,
    targetPid: pid_t?,
    frontmostPid: pid_t?,
    systemInput: Bool
  ) -> Bool {
    guard keyCode == 53, bannerVisible else { return false }
    // Never stop on Esc events synthesized by this helper itself.
    if let sourcePid, sourcePid == Int64(selfPid) { return false }
    let relevant = modifiers.intersection([.command, .control, .option, .shift])
    // Control+Option+Esc always stops Codex, even when working in a background app.
    if relevant == [.control, .option] { return true }
    // Plain Esc stops Codex when it is operating on the frontmost app, using
    // system input, or showing a preview — never when the user presses Esc in
    // a different foreground app.
    guard relevant.isEmpty else { return false }
    return systemInput || targetPid == nil || frontmostPid == targetPid
  }
}

/// The visual trace of what Codex does: an animated pointer that travels to
/// each target, a ripple on clicks, a highlight around the element, and a
/// banner naming the app with stop shortcut. Everything is click-through and
/// excluded from screen capture.
final class Overlay {
  static let shared = Overlay()

  enum Effect {
    case move
    case click(count: Int)
    case type
    case key(String)
    case scroll(String)
    case drag(to: CGPoint)
  }

  /// Testing only: let screen capture see the overlay (it is hidden from capture otherwise).
  var capturable = false
  private var windows: [CGDirectDisplayID: OverlayWindow] = [:]
  private var banner: BannerWindow?
  private var current: CGPoint?
  private var hideWork: DispatchWorkItem?
  private var bannerWork: DispatchWorkItem?
  private var monitors: [Any] = []
  private let stopLock = NSLock()
  private var stoppedAt: Date?
  private var activeTargetPid: pid_t?
  private var activeSystemInput = false

  /// True for a short while after the user pressed Esc.
  var isStopped: Bool {
    stopLock.lock()
    defer { stopLock.unlock() }
    guard let stoppedAt else { return false }
    return Date().timeIntervalSince(stoppedAt) < 20
  }

  func clearStop() {
    stopLock.lock()
    stoppedAt = nil
    stopLock.unlock()
  }

  func installKeyMonitor() {
    guard monitors.isEmpty else { return }
    let handler: (NSEvent) -> Void = { [weak self] event in
      guard let self else { return }
      let sourcePid = event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID)
      let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier
      guard StopMatch.shouldStop(
        keyCode: event.keyCode,
        modifiers: event.modifierFlags,
        sourcePid: sourcePid,
        selfPid: getpid(),
        bannerVisible: self.banner?.isVisible == true,
        targetPid: self.activeTargetPid,
        frontmostPid: frontmost,
        systemInput: self.activeSystemInput
      ) else { return }
      self.userStopped()
    }
    if let global = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: handler) {
      monitors.append(global)
    }
    if let local = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: {
      handler($0)
      return $0
    }) {
      monitors.append(local)
    }
  }

  private func userStopped() {
    stopLock.lock()
    stoppedAt = Date()
    stopLock.unlock()
    WindowPreviews.shared.clear()
    Log.write("user pressed Esc")
    banner?.show(text: "Stopped", detail: "Codex will ask before continuing", tone: .stopped)
    scheduleHide(after: 1.6)
  }

  // MARK: Geometry

  private static var primaryHeight: CGFloat { NSScreen.screens.first?.frame.height ?? 0 }

  /// A screen's frame in global top-left coordinates (the CG/AX space).
  static func cgFrame(_ screen: NSScreen) -> CGRect {
    CGRect(
      x: screen.frame.minX, y: primaryHeight - screen.frame.maxY,
      width: screen.frame.width, height: screen.frame.height)
  }

  private static func screen(containing point: CGPoint) -> NSScreen? {
    NSScreen.screens.first { cgFrame($0).contains(point) } ?? NSScreen.main
  }

  private func window(for screen: NSScreen) -> OverlayWindow {
    let id =
      (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
      ?? 0
    if let existing = windows[id], existing.frame == screen.frame { return existing }
    windows[id]?.orderOut(nil)
    let window = OverlayWindow(screen: screen)
    if capturable { window.sharingType = .readOnly }
    windows[id] = window
    return window
  }

  /// A short demonstration of the pointer on the main display (no permissions needed).
  func preview() {
    guard let screen = onMain({ NSScreen.main ?? NSScreen.screens.first }) else { return }
    let frame = onMain { Self.cgFrame(screen) }
    let center = CGPoint(x: frame.midX, y: frame.midY)
    let target = CGRect(x: center.x - 90, y: center.y - 18, width: 180, height: 36)
    show(.move, at: CGPoint(x: center.x - 220, y: center.y - 120), appName: "Preview", enabled: true)
    show(.click(count: 1), at: center, highlight: target, appName: "Preview", enabled: true)
    Thread.sleep(forTimeInterval: 0.5)
    show(.type, at: CGPoint(x: center.x + 160, y: center.y + 90), appName: "Preview", enabled: true)
    Thread.sleep(forTimeInterval: 0.6)
    show(.scroll("down"), at: CGPoint(x: center.x - 120, y: center.y + 150), appName: "Preview", enabled: true)
  }

  // MARK: Showing actions

  /// Animates the pointer to `point` (global top-left coordinates) and plays `effect`.
  /// Waits for the travel so the action lands when the pointer arrives.
  func show(
    _ effect: Effect, at point: CGPoint, highlight: CGRect? = nil, appName: String?,
    targetPid: pid_t? = nil, systemInput: Bool = false, enabled: Bool
  ) {
    guard enabled else { return }
    let travel: TimeInterval = onMain {
      guard let screen = Self.screen(containing: point) else { return 0 }
      hideWork?.cancel()
      installKeyMonitor()
      let window = window(for: screen)
      let origin = Self.cgFrame(screen).origin
      let local = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
      var start: CGPoint?
      if let current, let currentScreen = Self.screen(containing: current), currentScreen == screen {
        start = CGPoint(x: current.x - origin.x, y: current.y - origin.y)
      }
      for (_, other) in windows where other !== window { other.cursor.fadeOut() }
      window.orderFrontRegardless()
      let duration = window.cursor.move(to: local, from: start)
      if let highlight {
        window.cursor.highlight(
          CGRect(
            x: highlight.minX - origin.x, y: highlight.minY - origin.y,
            width: highlight.width, height: highlight.height), after: duration)
      }
      switch effect {
      case .click(let count): window.cursor.click(count: count, after: duration)
      case .type: window.cursor.label("Typing…", after: duration)
      case .key(let combo): window.cursor.label(combo, after: duration)
      case .scroll(let direction): window.cursor.label("Scroll \(direction)", after: duration)
      case .drag(let end):
        let localEnd = CGPoint(x: end.x - origin.x, y: end.y - origin.y)
        window.cursor.drag(to: localEnd, after: duration)
      case .move: break
      }
      if case .drag(let end) = effect { current = end } else { current = point }
      if let appName {
        showBanner(on: screen, appName: appName, targetPid: targetPid, systemInput: systemInput)
      }
      return duration
    }
    if travel > 0 { Thread.sleep(forTimeInterval: travel + 0.04) }
    onMain { scheduleHide(after: 2.6) }
    dumpForTesting(around: point)
  }

  /// Testing aid: with CODEX_DECK_CU_OVERLAY_DUMP=<dir>, render the overlay as it
  /// looks right after an action (the overlay is hidden from screen capture).
  private var dumpCount = 0
  private func dumpForTesting(around point: CGPoint) {
    guard let directory = ProcessInfo.processInfo.environment["CODEX_DECK_CU_OVERLAY_DUMP"] else { return }
    Thread.sleep(forTimeInterval: 0.12)
    onMain {
      guard let screen = Self.screen(containing: point), let window = windows.values.first(where: { $0.screen == screen || $0.frame == screen.frame }),
        let layer = window.contentView?.layer
      else { return }
      let origin = Self.cgFrame(screen).origin
      // A 360×240 crop around the target, in points, at 2×.
      let crop = CGRect(x: point.x - origin.x - 180, y: point.y - origin.y - 120, width: 360, height: 240)
      let scale: CGFloat = 2
      guard
        let context = CGContext(
          data: nil, width: Int(crop.width * scale), height: Int(crop.height * scale), bitsPerComponent: 8,
          bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)
      else { return }
      context.setFillColor(NSColor(white: 0.94, alpha: 1).cgColor)
      context.fill(CGRect(x: 0, y: 0, width: crop.width * scale, height: crop.height * scale))
      // Flip to the view's top-left coordinates, then move the crop to the origin.
      context.translateBy(x: 0, y: crop.height * scale)
      context.scaleBy(x: scale, y: -scale)
      context.translateBy(x: -crop.minX, y: -crop.minY)
      (layer.presentation() ?? layer).render(in: context)
      guard let image = context.makeImage() else { return }
      dumpCount += 1
      let url = URL(fileURLWithPath: directory).appendingPathComponent(String(format: "overlay-%02d.png", dumpCount))
      let rep = NSBitmapImageRep(cgImage: image)
      try? rep.representation(using: .png, properties: [:])?.write(to: url)
    }
  }

  /// The banner alone, for observations ("Codex is looking at Safari").
  func observing(appName: String, targetPid: pid_t? = nil, systemInput: Bool = false, enabled: Bool) {
    guard enabled else { return }
    onMain {
      installKeyMonitor()
      let screen = NSScreen.main ?? NSScreen.screens.first
      if let screen {
        showBanner(on: screen, appName: appName, targetPid: targetPid, systemInput: systemInput)
      }
      scheduleHide(after: 2.6)
    }
  }

  private func showBanner(on screen: NSScreen, appName: String, targetPid: pid_t?, systemInput: Bool) {
    activeTargetPid = targetPid
    activeSystemInput = systemInput
    if banner == nil {
      banner = BannerWindow()
      if capturable { banner?.sharingType = .readOnly }
    }
    let foreground = systemInput || targetPid == nil
      || NSWorkspace.shared.frontmostApplication?.processIdentifier == targetPid
    banner?.place(on: screen)
    banner?.show(
      text: "Codex is using \(appName)",
      detail: foreground ? "Esc to stop" : "⌃⌥Esc to stop",
      tone: .active)
  }

  private func scheduleHide(after delay: TimeInterval) {
    hideWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.activeTargetPid = nil
      self.activeSystemInput = false
      for (_, window) in self.windows { window.cursor.fadeOut() }
      self.banner?.hide()
    }
    hideWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }
}

// MARK: - Windows

final class OverlayWindow: NSPanel {
  let cursor: CursorView

  init(screen: NSScreen) {
    cursor = CursorView(frame: NSRect(origin: .zero, size: screen.frame.size))
    super.init(
      contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered, defer: false)
    setFrame(screen.frame, display: false)
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    ignoresMouseEvents = true
    level = .screenSaver
    sharingType = .none
    isReleasedWhenClosed = false
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    contentView = cursor
  }

  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

/// Draws the pointer with layers; coordinates are top-left based.
final class CursorView: NSView {
  private let pointer = CALayer()
  private let arrow = CAShapeLayer()
  private let tagLayer = CALayer()
  private let tagText = CATextLayer()
  private var visible = false

  static let accent = NSColor(srgbRed: 0.18, green: 0.45, blue: 1.0, alpha: 1)

  override var isFlipped: Bool { true }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.masksToBounds = false
    buildPointer()
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  private func buildPointer() {
    pointer.bounds = CGRect(x: 0, y: 0, width: 120, height: 60)
    pointer.anchorPoint = CGPoint(x: 0, y: 0)
    pointer.opacity = 0
    pointer.shadowColor = NSColor.black.cgColor
    pointer.shadowOpacity = 0.28
    pointer.shadowRadius = 4
    pointer.shadowOffset = CGSize(width: 0, height: 2)

    // A classic arrow, tip at (2, 2), drawn in flipped coordinates.
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 2, y: 2))
    path.addLine(to: CGPoint(x: 2, y: 24))
    path.addLine(to: CGPoint(x: 8, y: 18.5))
    path.addLine(to: CGPoint(x: 12.5, y: 28))
    path.addLine(to: CGPoint(x: 16.5, y: 26.2))
    path.addLine(to: CGPoint(x: 12.2, y: 17))
    path.addLine(to: CGPoint(x: 20, y: 17))
    path.closeSubpath()
    arrow.path = path
    arrow.fillColor = Self.accent.cgColor
    arrow.strokeColor = NSColor.white.cgColor
    arrow.lineWidth = 2
    arrow.lineJoin = .round
    pointer.addSublayer(arrow)

    tagLayer.frame = CGRect(x: 18, y: 26, width: 56, height: 20)
    tagLayer.backgroundColor = Self.accent.cgColor
    tagLayer.cornerRadius = 10
    tagLayer.borderColor = NSColor.white.withAlphaComponent(0.9).cgColor
    tagLayer.borderWidth = 1.5
    tagText.string = "Codex"
    tagText.font = NSFont.systemFont(ofSize: 11, weight: .semibold)
    tagText.fontSize = 11
    tagText.foregroundColor = NSColor.white.cgColor
    tagText.alignmentMode = .center
    tagText.contentsScale = NSScreen.main?.backingScaleFactor ?? 2
    tagText.frame = CGRect(x: 0, y: 3, width: 56, height: 16)
    tagLayer.addSublayer(tagText)
    pointer.addSublayer(tagLayer)
    layer?.addSublayer(pointer)
  }

  private func setTag(_ text: String) {
    let font = NSFont.systemFont(ofSize: 11, weight: .semibold)
    let width = ceil((text as NSString).size(withAttributes: [.font: font]).width) + 20
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    tagText.string = text
    tagLayer.frame.size.width = max(56, width)
    tagText.frame = CGRect(x: 0, y: 3, width: tagLayer.frame.width, height: 16)
    CATransaction.commit()
  }

  /// Moves the pointer; returns the travel time.
  func move(to point: CGPoint, from start: CGPoint?) -> TimeInterval {
    setTag("Codex")
    let target = CGPoint(x: point.x - 2, y: point.y - 2)
    let origin = start.map { CGPoint(x: $0.x - 2, y: $0.y - 2) } ?? CGPoint(x: target.x - 70, y: target.y + 50)
    let distance = hypot(target.x - origin.x, target.y - origin.y)
    let duration = visible || start == nil ? min(0.7, max(0.22, Double(distance) / 1600)) : 0.3

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if !visible { pointer.position = origin }
    pointer.removeAnimation(forKey: "fade")
    pointer.opacity = 1
    CATransaction.commit()

    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = visible ? 1 : 0
    fade.toValue = 1
    fade.duration = 0.18
    pointer.add(fade, forKey: "show")

    let travel = CAKeyframeAnimation(keyPath: "position")
    let path = CGMutablePath()
    path.move(to: pointer.position)
    // A gentle arc reads as a hand moving rather than a teleport.
    let mid = CGPoint(x: (pointer.position.x + target.x) / 2, y: (pointer.position.y + target.y) / 2)
    let bend = min(60, distance * 0.12)
    path.addQuadCurve(to: target, control: CGPoint(x: mid.x + bend * 0.4, y: mid.y - bend))
    travel.path = path
    travel.duration = duration
    travel.timingFunction = CAMediaTimingFunction(controlPoints: 0.32, 0.0, 0.18, 1.0)
    pointer.position = target
    pointer.add(travel, forKey: "travel")
    visible = true
    return duration
  }

  func click(count: Int, after delay: TimeInterval) {
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self else { return }
      let press = CAKeyframeAnimation(keyPath: "transform.scale")
      press.values = [1, 0.82, 1.04, 1]
      press.keyTimes = [0, 0.35, 0.75, 1]
      press.duration = 0.28
      self.arrow.add(press, forKey: "press")
      for index in 0..<max(1, min(count, 3)) {
        DispatchQueue.main.asyncAfter(deadline: .now() + Double(index) * 0.12) {
          self.ripple(at: CGPoint(x: self.pointer.position.x + 2, y: self.pointer.position.y + 2))
        }
      }
    }
  }

  private func ripple(at point: CGPoint) {
    let ring = CAShapeLayer()
    let radius: CGFloat = 18
    ring.path = CGPath(
      ellipseIn: CGRect(x: -radius, y: -radius, width: radius * 2, height: radius * 2),
      transform: nil)
    ring.position = point
    ring.fillColor = Self.accent.withAlphaComponent(0.18).cgColor
    ring.strokeColor = Self.accent.withAlphaComponent(0.9).cgColor
    ring.lineWidth = 2
    layer?.insertSublayer(ring, below: pointer)
    let scale = CABasicAnimation(keyPath: "transform.scale")
    scale.fromValue = 0.25
    scale.toValue = 1.5
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0.9
    fade.toValue = 0
    let group = CAAnimationGroup()
    group.animations = [scale, fade]
    group.duration = 0.5
    group.timingFunction = CAMediaTimingFunction(name: .easeOut)
    ring.opacity = 0
    ring.add(group, forKey: "ripple")
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) { ring.removeFromSuperlayer() }
  }

  func highlight(_ rect: CGRect, after delay: TimeInterval) {
    guard rect.width > 2, rect.height > 2, rect.width < bounds.width * 0.95 else { return }
    let box = CAShapeLayer()
    box.path = CGPath(
      roundedRect: rect.insetBy(dx: -3, dy: -3), cornerWidth: 6, cornerHeight: 6, transform: nil)
    box.fillColor = Self.accent.withAlphaComponent(0.08).cgColor
    box.strokeColor = Self.accent.withAlphaComponent(0.85).cgColor
    box.lineWidth = 2
    box.opacity = 0
    layer?.insertSublayer(box, below: pointer)
    let fade = CAKeyframeAnimation(keyPath: "opacity")
    fade.values = [0, 1, 1, 0]
    fade.keyTimes = [0, 0.15, 0.7, 1]
    fade.duration = 1.1
    fade.beginTime = CACurrentMediaTime() + max(0, delay - 0.1)
    box.add(fade, forKey: "highlight")
    DispatchQueue.main.asyncAfter(deadline: .now() + delay + 1.2) { box.removeFromSuperlayer() }
  }

  func label(_ text: String, after delay: TimeInterval) {
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      self?.setTag(text)
    }
  }

  func drag(to end: CGPoint, after delay: TimeInterval) {
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self else { return }
      self.setTag("Dragging")
      let target = CGPoint(x: end.x - 2, y: end.y - 2)
      let travel = CABasicAnimation(keyPath: "position")
      travel.fromValue = self.pointer.position
      travel.toValue = target
      travel.duration = 0.45
      travel.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      self.pointer.position = target
      self.pointer.add(travel, forKey: "drag")
    }
  }

  func fadeOut() {
    guard visible else { return }
    visible = false
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = pointer.presentation()?.opacity ?? 1
    fade.toValue = 0
    fade.duration = 0.4
    pointer.opacity = 0
    pointer.add(fade, forKey: "fade")
  }
}

/// "Codex is using Safari · Esc to stop", centred under the menu bar.
final class BannerWindow: NSPanel {
  enum Tone { case active, stopped }

  private let effect = NSVisualEffectView()
  private let dot = NSView()
  private let titleLabel = NSTextField(labelWithString: "")
  private let detailLabel = NSTextField(labelWithString: "")

  init() {
    super.init(
      contentRect: NSRect(x: 0, y: 0, width: 320, height: 36),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    isOpaque = false
    backgroundColor = .clear
    hasShadow = true
    ignoresMouseEvents = true
    level = .screenSaver
    sharingType = .none
    isReleasedWhenClosed = false
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    alphaValue = 0

    effect.material = .hudWindow
    effect.blendingMode = .behindWindow
    effect.state = .active
    effect.wantsLayer = true
    effect.layer?.cornerRadius = 18
    effect.layer?.masksToBounds = true
    contentView = effect

    dot.wantsLayer = true
    dot.layer?.cornerRadius = 4
    titleLabel.font = .systemFont(ofSize: 13, weight: .semibold)
    titleLabel.textColor = .labelColor
    detailLabel.font = .systemFont(ofSize: 12, weight: .regular)
    detailLabel.textColor = .secondaryLabelColor
    for view in [dot, titleLabel, detailLabel] {
      view.translatesAutoresizingMaskIntoConstraints = false
      effect.addSubview(view)
    }
    NSLayoutConstraint.activate([
      dot.leadingAnchor.constraint(equalTo: effect.leadingAnchor, constant: 16),
      dot.centerYAnchor.constraint(equalTo: effect.centerYAnchor),
      dot.widthAnchor.constraint(equalToConstant: 8),
      dot.heightAnchor.constraint(equalToConstant: 8),
      titleLabel.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 9),
      titleLabel.centerYAnchor.constraint(equalTo: effect.centerYAnchor),
      detailLabel.leadingAnchor.constraint(equalTo: titleLabel.trailingAnchor, constant: 10),
      detailLabel.centerYAnchor.constraint(equalTo: effect.centerYAnchor),
      detailLabel.trailingAnchor.constraint(equalTo: effect.trailingAnchor, constant: -16),
    ])
  }

  override var canBecomeKey: Bool { false }

  func place(on screen: NSScreen) {
    let size = effect.fittingSize
    let width = max(240, size.width)
    let visible = screen.visibleFrame
    setFrame(
      NSRect(x: visible.midX - width / 2, y: visible.maxY - 36 - 12, width: width, height: 36),
      display: true)
  }

  func show(text: String, detail detailText: String, tone: Tone) {
    titleLabel.stringValue = text
    detailLabel.stringValue = detailText
    let color: NSColor = tone == .active ? CursorView.accent : .systemOrange
    dot.layer?.backgroundColor = color.cgColor
    if tone == .active {
      let pulse = CABasicAnimation(keyPath: "opacity")
      pulse.fromValue = 1
      pulse.toValue = 0.35
      pulse.duration = 0.8
      pulse.autoreverses = true
      pulse.repeatCount = .infinity
      dot.layer?.add(pulse, forKey: "pulse")
    } else {
      dot.layer?.removeAllAnimations()
    }
    if let screen = screen ?? NSScreen.main { place(on: screen) }
    orderFrontRegardless()
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.18
      animator().alphaValue = 1
    }
  }

  func hide() {
    NSAnimationContext.runAnimationGroup({ context in
      context.duration = 0.3
      animator().alphaValue = 0
    }, completionHandler: { [weak self] in
      if self?.alphaValue == 0 { self?.orderOut(nil) }
    })
  }
}
