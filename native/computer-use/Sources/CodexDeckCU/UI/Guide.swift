import AppKit
import Combine
import ScreenCaptureKit
import SwiftUI

/// Live permission state, polled while a window is open.
final class PermissionModel: ObservableObject {
  static let shared = PermissionModel()

  @Published var accessibility = Permissions.accessibility
  @Published var screenRecording = Permissions.screenRecording
  /// Screen Recording switched on in System Settings but not yet live in this process.
  @Published var screenRecordingNeedsRestart = false
  @Published var requested: Set<PermissionKind> = []
  private var timer: Timer?
  private var users = 0

  func granted(_ kind: PermissionKind) -> Bool {
    kind == .accessibility ? accessibility : screenRecording
  }

  func retain() {
    users += 1
    guard timer == nil else { return }
    refresh()
    timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      self?.refresh()
    }
  }

  func release() {
    users = max(0, users - 1)
    if users == 0 {
      timer?.invalidate()
      timer = nil
    }
  }

  func refresh() {
    let ax = Permissions.accessibility
    let screen = Permissions.screenRecording
    if ax != accessibility { accessibility = ax }
    if screen != screenRecording { screenRecording = screen }
    if requested.contains(.screenRecording), !screen {
      // Preflight in this process only turns true after a relaunch; ask
      // ScreenCaptureKit whether the grant already exists.
      SCShareableContentProbe.probe { [weak self] granted in
        DispatchQueue.main.async {
          if self?.screenRecordingNeedsRestart != granted { self?.screenRecordingNeedsRestart = granted }
        }
      }
    } else if screenRecordingNeedsRestart {
      screenRecordingNeedsRestart = false
    }
    if ax { DragHelper.shared.dismiss(for: .accessibility) }
    if screen { DragHelper.shared.dismiss(for: .screenRecording) }
  }

  func allow(_ kind: PermissionKind) {
    requested.insert(kind)
    Permissions.register(kind)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
      Permissions.openSettings(kind)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
        DragHelper.shared.show(for: kind)
      }
    }
  }

  /// Removes a stale entry (from an earlier build), then adds this build again.
  func resetAndAllow(_ kind: PermissionKind) {
    DispatchQueue.global(qos: .userInitiated).async {
      Permissions.reset(kind)
      DispatchQueue.main.async { self.allow(kind) }
    }
  }
}

enum SCShareableContentProbe {
  static func probe(_ done: @escaping (Bool) -> Void) {
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
      done(content != nil && error == nil)
    }
  }
}

final class GuideController {
  static let shared = GuideController()
  private var window: FloatingWindow?

  func show(focus: PermissionKind? = nil) {
    if window == nil {
      let view = GuideView(onClose: { [weak self] in self?.close() })
      window = FloatingWindow(size: NSSize(width: 460, height: 420), content: view)
      PermissionModel.shared.retain()
    }
    window?.present()
    if let focus, !Permissions.isGranted(focus) { PermissionModel.shared.allow(focus) }
  }

  func close() {
    window?.orderOut(nil)
    window = nil
    PermissionModel.shared.release()
    DragHelper.shared.dismissAll()
  }
}

struct GuideView: View {
  @ObservedObject var model = PermissionModel.shared
  var onClose: () -> Void

  var allGranted: Bool { model.accessibility && model.screenRecording }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(alignment: .top, spacing: 12) {
        AppIcon(size: 44)
        VStack(alignment: .leading, spacing: 4) {
          Text("Allow Codex to use your Mac")
            .font(.system(size: 17, weight: .semibold))
          Text("Codex Deck Computer Use needs two macOS permissions. They belong to this helper app only.")
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 8)
        CloseButton(action: onClose)
      }
      Card {
        row(.accessibility, symbol: "cursorarrow.click.2")
        Divider().padding(.leading, 56)
        row(.screenRecording, symbol: "rectangle.dashed.badge.record")
      }
      if allGranted {
        HStack(spacing: 8) {
          Image(systemName: "checkmark.seal.fill").foregroundStyle(.green)
          Text("All set. Codex can now see and operate your apps.")
            .font(.system(size: 13, weight: .medium))
        }
        .transition(.opacity)
      } else {
        Text(
          "Click Allow: System Settings opens on the right page and a small window shows the app icon. Drag it into the list, then switch it on."
        )
        .font(.system(size: 12))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      }
      HStack {
        Spacer()
        Button(allGranted ? "Done" : "Later", action: onClose)
          .buttonStyle(PillButtonStyle(prominent: allGranted))
      }
    }
    .padding(20)
    .frame(width: 460)
    .background(PanelBackground())
    .animation(.easeInOut(duration: 0.2), value: allGranted)
  }

  @ViewBuilder
  func row(_ kind: PermissionKind, symbol: String) -> some View {
    HStack(spacing: 12) {
      Image(systemName: symbol)
        .font(.system(size: 17, weight: .medium))
        .foregroundStyle(Color.accentColor)
        .frame(width: 32, height: 32)
        .background(RoundedRectangle(cornerRadius: 8).fill(Color.accentColor.opacity(0.12)))
      VStack(alignment: .leading, spacing: 2) {
        Text(kind.title).font(.system(size: 14, weight: .semibold))
        Text(kind.summary).font(.system(size: 12)).foregroundStyle(.secondary)
      }
      Spacer()
      if model.granted(kind) {
        StatusPill(text: "Allowed", good: true)
      } else if kind == .screenRecording && model.screenRecordingNeedsRestart {
        Button("Restart helper") { Service.shared.relaunch() }
          .buttonStyle(PillButtonStyle(prominent: true))
      } else {
        Button(model.requested.contains(kind) ? "Show again" : "Allow") { model.allow(kind) }
          .buttonStyle(PillButtonStyle(prominent: true))
      }
    }
    .padding(.horizontal, 14)
    .padding(.top, 12)
    .padding(.bottom, showsHint(kind) ? 4 : 12)
    if showsHint(kind) {
      let restart = kind == .screenRecording && model.requested.contains(kind)
      VStack(alignment: .leading, spacing: 2) {
        Text(
          restart
            ? "Already switched on? macOS applies it after a restart."
            : "Switched on but still not allowed? The list may hold an older copy of the helper."
        )
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 10) {
          if restart {
            Button("Restart helper") { Service.shared.relaunch() }
          }
          Button("Reset and add again") { model.resetAndAllow(kind) }
            .help("Remove Codex Deck Computer Use from the \(kind.title) list, then add this copy again")
        }
        .buttonStyle(.link)
        .font(.system(size: 11, weight: .medium))
      }
      .padding(.leading, 58)
      .padding(.trailing, 14)
      .padding(.bottom, 10)
    }
  }

  /// Help for a permission that is not live yet: a restart (Screen Recording)
  /// or a stale entry from an earlier build.
  func showsHint(_ kind: PermissionKind) -> Bool {
    !model.granted(kind) && !(kind == .screenRecording && model.screenRecordingNeedsRestart)
  }
}

struct VisualEffect: NSViewRepresentable {
  var material: NSVisualEffectView.Material

  /// The windows' backdrop; a drag that starts on it (the margins) moves the window.
  final class BackdropView: NSVisualEffectView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
  }

  func makeNSView(context: Context) -> NSVisualEffectView {
    let view = BackdropView()
    view.material = material
    view.blendingMode = .behindWindow
    view.state = .active
    return view
  }
  func updateNSView(_ view: NSVisualEffectView, context: Context) {}
}

/// A small floating window next to System Settings with the app icon to drag
/// into the permission list.
final class DragHelper {
  static let shared = DragHelper()
  private var panel: NSPanel?
  private var kind: PermissionKind?

  func show(for kind: PermissionKind) {
    dismissAll()
    self.kind = kind
    let view = DragHelperView(kind: kind, appURL: Bundle.main.bundleURL) { [weak self] in
      self?.dismissAll()
    }
    let panel = NSPanel(
      contentRect: NSRect(x: 0, y: 0, width: 380, height: 112),
      styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel], backing: .buffered,
      defer: false)
    panel.titlebarAppearsTransparent = true
    panel.titleVisibility = .hidden
    for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
      panel.standardWindowButton(button)?.isHidden = true
    }
    panel.isMovableByWindowBackground = true
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.isReleasedWhenClosed = false
    let host = NSHostingView(rootView: view)
    host.sizingOptions = [.preferredContentSize]
    panel.contentView = host
    if let screen = NSScreen.main {
      let frame = screen.visibleFrame
      panel.setFrameOrigin(NSPoint(x: frame.midX - 190, y: frame.minY + 36))
    }
    panel.orderFrontRegardless()
    self.panel = panel
  }

  func dismiss(for kind: PermissionKind) {
    if self.kind == kind { dismissAll() }
  }

  func dismissAll() {
    panel?.orderOut(nil)
    panel = nil
    kind = nil
  }
}

struct DragHelperView: View {
  var kind: PermissionKind
  var appURL: URL
  var onClose: () -> Void
  @State private var nudge = false

  var body: some View {
    HStack(spacing: 14) {
      // The icon stays put so it is easy to grab; the arrow does the nudging.
      ZStack {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(
            Color.accentColor.opacity(0.55), style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
          .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .fill(Color.accentColor.opacity(0.08)))
        DraggableFile(url: appURL, size: 52)
          .frame(width: 52, height: 52)
          .help("Drag into the \(kind.title) list")
      }
      .frame(width: 72, height: 72)
      .overlay(alignment: .topTrailing) {
        Image(systemName: "arrow.up.forward")
          .font(.system(size: 12, weight: .bold))
          .foregroundStyle(.white)
          .frame(width: 22, height: 22)
          .background(Circle().fill(Color.accentColor))
          .offset(x: nudge ? 10 : 6, y: nudge ? -10 : -6)
          .animation(.easeInOut(duration: 0.7).repeatForever(autoreverses: true), value: nudge)
          .allowsHitTesting(false)
      }
      VStack(alignment: .leading, spacing: 3) {
        Text("Drag into \(kind.title)")
          .font(.system(size: 14, weight: .semibold))
        Text("Drop this icon into the list in System Settings, then switch Codex Deck Computer Use on.")
          .font(.system(size: 12))
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 0)
      CloseButton(action: onClose)
    }
    .padding(16)
    .frame(width: 380)
    .background(VisualEffect(material: .hudWindow).ignoresSafeArea())
    // The hidden title bar would otherwise push the content down.
    .ignoresSafeArea()
    .onAppear { nudge = true }
  }
}
