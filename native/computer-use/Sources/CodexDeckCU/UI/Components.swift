import AppKit
import SwiftUI

/// A floating, rounded window without title bar chrome, movable by its
/// background. The SwiftUI content draws its own rounded material; the window
/// itself is transparent and follows the content's preferred size.
final class FloatingWindow: NSWindow {
  static let cornerRadius: CGFloat = 20

  init<Content: View>(size: NSSize, content: Content) {
    super.init(
      contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless],
      backing: .buffered, defer: false)
    isMovableByWindowBackground = true
    isReleasedWhenClosed = false
    level = .floating
    collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    isOpaque = false
    backgroundColor = .clear
    hasShadow = true
    let shaped =
      content
      .clipShape(RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous)
          .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5))
    let controller = NSHostingController(rootView: AnyView(shaped))
    controller.sizingOptions = [.preferredContentSize]
    contentViewController = controller
  }

  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }

  func present() {
    if !isVisible {
      contentViewController?.view.layoutSubtreeIfNeeded()
      if let size = contentViewController?.preferredContentSize, size.width > 0, size.height > 0 {
        setContentSize(size)
      }
      center()
    }
    NSApp.activate(ignoringOtherApps: true)
    makeKeyAndOrderFront(nil)
    invalidateShadow()
  }
}

/// Lets a window be dragged by its empty space, as Kimi's panel is: applied
/// to the window's backdrop, it sees only presses that no card, label or
/// control in front of it takes. A borderless window's
/// isMovableByWindowBackground never sees them, because the SwiftUI hosting
/// view takes every mouse-down.
struct MovesWindow: ViewModifier {
  private final class Drag {
    weak var window: NSWindow?
    var start: (mouse: NSPoint, origin: NSPoint)?
  }
  @State private var drag = Drag()

  func body(content: Content) -> some View {
    content
      .background(WindowReader { [drag] window in drag.window = window })
      .gesture(
        DragGesture(minimumDistance: 2, coordinateSpace: .global)
          .onChanged { [drag] value in
            guard let window = drag.window else { return }
            let mouse = NSEvent.mouseLocation
            // Where the press was (screen y points up), so the window keeps
            // the same spot under the pointer from the first move.
            let pressed = NSPoint(
              x: mouse.x - value.translation.width, y: mouse.y + value.translation.height)
            let start = drag.start ?? (pressed, window.frame.origin)
            drag.start = start
            window.setFrameOrigin(
              NSPoint(
                x: start.origin.x + mouse.x - start.mouse.x,
                y: start.origin.y + mouse.y - start.mouse.y))
          }
          .onEnded { [drag] _ in drag.start = nil })
  }
}

extension View {
  func movesWindow() -> some View { modifier(MovesWindow()) }
}

/// Reports the window a SwiftUI view is in; invisible to clicks.
struct WindowReader: NSViewRepresentable {
  var found: (NSWindow?) -> Void

  final class ReaderView: NSView {
    var found: ((NSWindow?) -> Void)?
    override func viewDidMoveToWindow() { found?(window) }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
  }

  func makeNSView(context: Context) -> ReaderView {
    let view = ReaderView()
    view.found = found
    return view
  }

  func updateNSView(_ view: ReaderView, context: Context) {
    view.found = found
    found(view.window)
  }
}

struct AppIcon: View {
  var size: CGFloat = 40
  var body: some View {
    Image(nsImage: IconArt.image(size: size * 2))
      .resizable()
      .interpolation(.high)
      .frame(width: size, height: size)
  }
}

/// Rounded card used by both windows: a little lighter than the window in
/// both appearances, so it sits on top of it rather than sinking into it.
struct Card<Content: View>: View {
  @Environment(\.colorScheme) private var scheme
  @ViewBuilder var content: Content
  var body: some View {
    VStack(spacing: 0) { content }
      .background(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .fill(Color.white.opacity(scheme == .dark ? 0.07 : 0.78))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .strokeBorder(Color.primary.opacity(scheme == .dark ? 0.08 : 0.05))
      )
  }
}

/// The windows' backdrop: the popover material with the window colour laid
/// over it, so busy wallpaper behind does not turn it muddy.
struct PanelBackground: View {
  var body: some View {
    ZStack {
      VisualEffect(material: .popover)
      Color(nsColor: .windowBackgroundColor).opacity(0.55)
    }
    .ignoresSafeArea()
    .movesWindow()
  }
}

/// A switch that keeps its accent colour while the window is inactive. The
/// system switch turns grey then, which reads as "off" in a floating panel
/// that sits beside the app the user is in.
struct DeckSwitchStyle: ToggleStyle {
  func makeBody(configuration: Configuration) -> some View {
    Button {
      withAnimation(.spring(response: 0.25, dampingFraction: 0.82)) {
        configuration.isOn.toggle()
      }
    } label: {
      ZStack(alignment: configuration.isOn ? .trailing : .leading) {
        Capsule()
          .fill(configuration.isOn ? Color.accentColor : Color.primary.opacity(0.16))
        Circle()
          .fill(Color.white)
          .shadow(color: .black.opacity(0.22), radius: 1.2, y: 0.6)
          .padding(2)
      }
      .frame(width: 36, height: 21)
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    // VoiceOver sees an ordinary switch with the toggle's label.
    .accessibilityRepresentation {
      Toggle(isOn: configuration.$isOn) { configuration.label }
    }
  }
}

struct StatusPill: View {
  var text: String
  var good: Bool
  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: good ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
        .font(.system(size: 11, weight: .semibold))
      Text(text).font(.system(size: 12, weight: .medium))
    }
    .foregroundStyle(good ? Color.green : Color.orange)
    .padding(.horizontal, 9)
    .padding(.vertical, 4)
    .background(Capsule().fill((good ? Color.green : Color.orange).opacity(0.12)))
  }
}

struct PillButtonStyle: ButtonStyle {
  var prominent = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.system(size: 13, weight: .semibold))
      .padding(.horizontal, 14)
      .padding(.vertical, 6)
      .foregroundStyle(prominent ? Color.white : Color.primary)
      .background(
        Capsule().fill(
          prominent
            ? Color.accentColor.opacity(configuration.isPressed ? 0.8 : 1)
            : Color.primary.opacity(configuration.isPressed ? 0.12 : 0.07))
      )
      .overlay(Capsule().strokeBorder(Color.primary.opacity(prominent ? 0 : 0.1)))
      .contentShape(Capsule())
  }
}

struct CloseButton: View {
  var action: () -> Void
  var body: some View {
    Button(action: action) {
      Image(systemName: "xmark")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(.secondary)
        .frame(width: 28, height: 28)
        .background(Circle().fill(Color.primary.opacity(0.06)))
    }
    .buttonStyle(.plain)
    .help("Close")
  }
}

/// An NSView that starts a drag of a file (the app bundle, the extension folder).
struct DraggableFile: NSViewRepresentable {
  var url: URL
  var size: CGFloat

  func makeNSView(context: Context) -> DragSourceView {
    let view = DragSourceView()
    view.url = url
    view.size = size
    return view
  }

  func updateNSView(_ view: DragSourceView, context: Context) {
    view.url = url
    view.size = size
    view.needsDisplay = true
  }
}

final class DragSourceView: NSView, NSDraggingSource {
  var url: URL?
  var size: CGFloat = 56
  private var mouseDownEvent: NSEvent?

  override var intrinsicContentSize: NSSize { NSSize(width: size, height: size) }
  // The windows move by their background; a drag that starts here must move
  // the file, not the window.
  override var mouseDownCanMoveWindow: Bool { false }
  // The helper sits beside System Settings and is usually inactive: the first
  // click must start the drag rather than only activate the window.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  private var icon: NSImage {
    guard let url else { return NSImage() }
    let image = NSWorkspace.shared.icon(forFile: url.path)
    image.size = NSSize(width: size, height: size)
    return image
  }

  override func draw(_ dirtyRect: NSRect) {
    icon.draw(in: bounds)
  }

  override func resetCursorRects() {
    addCursorRect(bounds, cursor: .openHand)
  }

  override func mouseDown(with event: NSEvent) {
    mouseDownEvent = event
  }

  override func mouseDragged(with event: NSEvent) {
    guard let url, let down = mouseDownEvent else { return }
    let start = down.locationInWindow
    let now = event.locationInWindow
    guard hypot(now.x - start.x, now.y - start.y) >= 3 else { return }
    mouseDownEvent = nil
    let item = NSDraggingItem(pasteboardWriter: url as NSURL)
    item.setDraggingFrame(bounds, contents: icon)
    let session = beginDraggingSession(with: [item], event: down, source: self)
    session.animatesToStartingPositionsOnCancelOrFail = true
  }

  override func mouseUp(with event: NSEvent) {
    mouseDownEvent = nil
  }

  func draggingSession(
    _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
  ) -> NSDragOperation {
    context == .outsideApplication ? [.copy, .link, .generic] : []
  }

  func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
}
