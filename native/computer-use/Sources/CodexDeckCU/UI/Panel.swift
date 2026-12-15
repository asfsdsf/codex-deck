import AppKit
import Combine
import SwiftUI

/// The browser bridge Codex Deck runs on this Mac (see browser-control/bridge.mjs).
enum BrowserBridge {
  static let port = Int(ProcessInfo.processInfo.environment["CODEX_DECK_BROWSER_PORT"] ?? "") ?? 17860

  struct Status: Equatable {
    var running = false
    var connected = false
    var browser: String?
  }

  static func fetch(_ done: @escaping (Status) -> Void) {
    guard let url = URL(string: "http://127.0.0.1:\(port)/status") else { return done(Status()) }
    var request = URLRequest(url: url, timeoutInterval: 1.5)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    URLSession.shared.dataTask(with: request) { data, _, _ in
      guard let data, let json = JSON.decodeObject(data) else { return done(Status()) }
      let extensions = json["extensions"] as? [JSONObject] ?? []
      done(
        Status(
          running: true, connected: json["extensionConnected"] as? Bool ?? !extensions.isEmpty,
          browser: extensions.first?["browser"] as? String))
    }.resume()
  }
}

enum PanelPage: Equatable {
  case main
  case idleChecks
  /// The unpacked extension's setup, with the folder to drag.
  case browserSetup
  /// Connecting other agents (Claude Code, ChatGPT, Kimi Code, Antigravity).
  case agents
  /// The MCP setup to hand to any other agent.
  case manualSetup
}

final class PanelModel: ObservableObject {
  static let shared = PanelModel()

  @Published var settings = HelperSettings.load()
  @Published var deck = DeckInfo.load()
  @Published var browser = BrowserBridge.Status()
  @Published var page = PanelPage.main
  @Published var agents: [AgentID: AgentStatus] = [:]
  @Published var busyAgents: Set<AgentID> = []
  @Published var agentErrors: [AgentID: String] = [:]
  /// The agent connected last, to remind the user to restart it.
  @Published var restartReminder: String?
  private var timer: Timer?
  private let agentQueue = DispatchQueue(label: "codex-deck-cu.agents")

  func reload() { settings = HelperSettings.load() }

  func start() {
    reload()
    poll()
    refreshAgents()
    timer?.invalidate()
    timer = Timer.scheduledTimer(withTimeInterval: 2.5, repeats: true) { [weak self] _ in self?.poll() }
  }

  func stop() {
    timer?.invalidate()
    timer = nil
  }

  private func poll() {
    let deck = DeckInfo.load()
    if deck != self.deck { self.deck = deck }
    BrowserBridge.fetch { status in
      DispatchQueue.main.async {
        if self.browser != status { self.browser = status }
        if status.connected, self.page == .browserSetup { self.page = .main }
      }
    }
  }

  func update(_ change: (inout HelperSettings) -> Void) {
    var next = HelperSettings.load()
    change(&next)
    next.save()
    settings = next
    if !next.previewsEnabled { WindowPreviews.shared.clear() }
  }

  /// The extension folder: the one the user's own Codex Deck publishes first,
  /// then the one the last Codex Deck to open the panel passed, if it exists.
  var extensionURL: URL? {
    [deck.extensionDirectory, settings.extensionDirectory]
      .compactMap { $0 }
      .first { FileManager.default.fileExists(atPath: $0) }
      .map { URL(fileURLWithPath: $0, isDirectory: true) }
  }

  /// Codex Deck's Computer use settings, on the Codex Deck the user runs
  /// (deck.json) rather than whichever one opened the panel last.
  var deckSettingsURL: URL? {
    guard let base = deck.url ?? settings.deckURL, var components = URLComponents(string: base),
      components.scheme == "http" || components.scheme == "https"
    else { return nil }
    if components.path.isEmpty { components.path = "/" }
    components.queryItems =
      (components.queryItems ?? []).filter { $0.name != "settings" }
      + [URLQueryItem(name: "settings", value: "codex-deck.computer-use")]
    return components.url
  }

  // MARK: Agents

  var servers: [MCPServerSpec] { HelperServers.all(deck) }

  var connectedAgents: Int { agents.values.filter(\.connected).count }

  /// Reads every agent's MCP settings (off the main thread: finding the
  /// agents' command-line tools asks the login shell for its PATH).
  func refreshAgents() {
    let servers = self.servers
    agentQueue.async {
      var statuses: [AgentID: AgentStatus] = [:]
      for agent in AgentDefinition.all {
        statuses[agent.id] = AgentConnector.status(agent, servers: servers)
      }
      DispatchQueue.main.async { self.agents = statuses }
    }
  }

  func setAgent(_ agent: AgentDefinition, on: Bool) {
    guard !busyAgents.contains(agent.id) else { return }
    busyAgents.insert(agent.id)
    agentErrors[agent.id] = nil
    let servers = self.servers
    agentQueue.async {
      var failure: String?
      do {
        if on {
          try AgentConnector.connect(agent, servers: servers)
        } else {
          try AgentConnector.disconnect(agent, servers: servers)
        }
      } catch {
        failure = describe(error)
      }
      // Every agent: two of them may share one settings file.
      var statuses: [AgentID: AgentStatus] = [:]
      for each in AgentDefinition.all {
        statuses[each.id] = AgentConnector.status(each, servers: servers)
      }
      DispatchQueue.main.async {
        self.busyAgents.remove(agent.id)
        self.agents = statuses
        self.agentErrors[agent.id] = failure
        if failure == nil { self.restartReminder = on ? agent.title : nil }
      }
    }
  }

  static let browsers: [(name: String, app: String)] = [
    ("Chrome", "Google Chrome"), ("Edge", "Microsoft Edge"),
  ]

  static func isInstalled(_ app: String) -> Bool {
    NSWorkspace.shared.urlForApplication(
      withBundleIdentifier: app == "Google Chrome" ? "com.google.Chrome" : "com.microsoft.edgemac")
      != nil
  }

  func openExtensionsPage(_ app: String) {
    let page = app == "Microsoft Edge" ? "edge://extensions" : "chrome://extensions"
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    process.arguments = ["-a", app, page]
    try? process.run()
  }
}

final class PanelController {
  static let shared = PanelController()
  private var window: FloatingWindow?

  func show() {
    if window == nil {
      window = FloatingWindow(
        size: NSSize(width: 440, height: 520),
        content: PanelView(onClose: { [weak self] in self?.close() }))
      PermissionModel.shared.retain()
      PanelModel.shared.start()
    }
    window?.present()
  }

  func close() {
    window?.orderOut(nil)
    window = nil
    PanelModel.shared.page = .main
    PermissionModel.shared.release()
    PanelModel.shared.stop()
  }
}

struct PanelView: View {
  @ObservedObject var model = PanelModel.shared
  @ObservedObject var permissions = PermissionModel.shared
  var onClose: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 12) {
        AppIcon(size: 36)
        Text("Codex Deck Computer Use")
          .font(.system(size: 17, weight: .semibold))
        Spacer()
        CloseButton(action: onClose)
      }
      Text("Manage what Codex can do with your apps and web pages.")
        .font(.system(size: 13))
        .foregroundStyle(.secondary)

      switch model.page {
      case .browserSetup:
        BrowserSetupView(model: model)
          .transition(.opacity.combined(with: .move(edge: .trailing)))
      case .agents:
        AgentsView(model: model)
          .transition(.opacity.combined(with: .move(edge: .trailing)))
      case .manualSetup:
        ManualSetupView(model: model)
          .transition(.opacity.combined(with: .move(edge: .trailing)))
      case .idleChecks:
        IdleChecksView(model: model)
      case .main:
        ScrollView {
          VStack(alignment: .leading, spacing: 14) {
            section("Control") {
              Card {
                toggleRow(
                  symbol: "cursorarrow.click.2", title: "Computer apps",
                  detail: "Allow Codex to read the screen, click, and type in apps.",
                  isOn: Binding(
                    get: { model.settings.computerUse },
                    set: { value in model.update { $0.computerUse = value } }))
                Divider().padding(.leading, 52)
                browserRow
                Divider().padding(.leading, 52)
                toggleRow(
                  symbol: "cursorarrow.rays", title: "Show Codex's pointer",
                  detail: "Animate a pointer and highlight what Codex is working on.",
                  isOn: Binding(
                    get: { model.settings.showCursor },
                    set: { value in model.update { $0.showCursor = value } }))
              }
            }
            section("Permissions") {
              Card {
                permissionRow(.accessibility, symbol: "hand.point.up.left")
                Divider().padding(.leading, 52)
                permissionRow(.screenRecording, symbol: "rectangle.dashed.badge.record")
              }
            }
            section("Desktop activity") {
              Card {
                toggleRow(
                  symbol: "rectangle.on.rectangle", title: "Live window previews",
                  detail: "Float a local preview of each window Codex uses. Requires Screen Recording.",
                  isOn: Binding(
                    get: { model.settings.livePreviews ?? true },
                    set: { value in model.update { $0.livePreviews = value } }))
                Divider().padding(.leading, 52)
                Button { model.page = .idleChecks } label: {
                  row(symbol: "hand.raised", title: "Idle checks", detail: "Wait for a pause before changing focus or using system input.") {
                    Image(systemName: "chevron.right").foregroundStyle(.secondary)
                  }
                }.buttonStyle(.plain)
              }
            }
            section("Agents") {
              Card { agentsRow }
            }
          }.padding(.horizontal, 1)
        }.frame(height: min(552, (NSScreen.main?.visibleFrame.height ?? 768) - 205))
      }

      Divider()
      HStack {
        if let url = model.deckSettingsURL {
          Button("Codex Deck settings") { NSWorkspace.shared.open(url) }
            .buttonStyle(.plain)
            .font(.system(size: 13, weight: .medium))
            .help(url.absoluteString)
        }
        Spacer()
        Button("Quit") { NSApp.terminate(nil) }
          .buttonStyle(.plain)
          .font(.system(size: 13))
          .foregroundStyle(.secondary)
      }
    }
    .padding(20)
    .frame(width: 440)
    .background(PanelBackground())
    .animation(.easeInOut(duration: 0.2), value: model.page)
  }

  /// Opens the page that connects Claude Code, ChatGPT, Kimi Code and Antigravity.
  var agentsRow: some View {
    Button {
      model.page = .agents
      model.refreshAgents()
    } label: {
      row(
        symbol: "person.2", title: "Other agents",
        detail: "Give Claude Code, ChatGPT, Kimi Code or Antigravity these tools too."
      ) {
        HStack(spacing: 6) {
          Text(model.agents.isEmpty ? "" : model.connectedAgents == 0 ? "None connected" : "\(model.connectedAgents) connected")
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.secondary)
          Image(systemName: "chevron.right")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(.secondary)
        }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder
  func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(.secondary)
      content()
    }
  }

  func icon(_ symbol: String) -> some View {
    Image(systemName: symbol)
      .font(.system(size: 16, weight: .medium))
      .foregroundStyle(.primary)
      .frame(width: 28, height: 28)
  }

  /// A row as in Kimi's panel: icon, title and control on one line, the
  /// explanation below at full width.
  func row<Accessory: View>(
    symbol: String, title: String, detail: String, extra: AnyView? = nil,
    @ViewBuilder accessory: () -> Accessory
  ) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 12) {
        icon(symbol)
        Text(title).font(.system(size: 14, weight: .semibold))
        Spacer(minLength: 8)
        accessory()
      }
      VStack(alignment: .leading, spacing: 5) {
        Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
        if let extra { extra }
      }
      .padding(.leading, 40)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
  }

  func toggleRow(symbol: String, title: String, detail: String, isOn: Binding<Bool>) -> some View {
    row(symbol: symbol, title: title, detail: detail) {
      Toggle(title, isOn: isOn).toggleStyle(DeckSwitchStyle())
    }
  }

  var browserStatus: some View {
    HStack(spacing: 5) {
      Circle()
        .fill(model.browser.connected ? Color.green : model.browser.running ? Color.orange : Color.secondary)
        .frame(width: 6, height: 6)
      Text(
        model.browser.connected
          ? "\(model.browser.browser ?? "Browser") connected"
          : model.browser.running ? "Extension not connected" : "Bridge offline: open Codex Deck"
      )
      .font(.system(size: 11, weight: .medium))
      .foregroundStyle(.secondary)
      .fixedSize(horizontal: false, vertical: true)
    }
  }

  var browserRow: some View {
    row(
      symbol: "safari", title: "Browser",
      detail: "Read pages, click, and fill in forms in Chrome or Edge.",
      extra: AnyView(browserStatus)
    ) {
      if model.browser.connected {
        Toggle(
          "Browser",
          isOn: Binding(
            get: { model.settings.browser },
            set: { value in model.update { $0.browser = value } })
        )
        .toggleStyle(DeckSwitchStyle())
      } else {
        Button("Set up") { model.page = .browserSetup }
          .buttonStyle(PillButtonStyle())
      }
    }
  }

  func permissionRow(_ kind: PermissionKind, symbol: String) -> some View {
    row(symbol: symbol, title: kind.title, detail: kind.summary) {
      if permissions.granted(kind) {
        StatusPill(text: "Allowed", good: true)
      } else {
        Button("Allow") { GuideController.shared.show(focus: kind) }
          .buttonStyle(PillButtonStyle(prominent: true))
      }
    }
  }
}

/// Step-by-step setup of the unpacked extension, with the folder to drag.
struct BrowserSetupView: View {
  @ObservedObject var model: PanelModel

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        BackButton { model.page = .main }
        Spacer()
        HStack(spacing: 5) {
          ProgressView().controlSize(.small)
          Text("Waiting for the extension").font(.system(size: 11)).foregroundStyle(.secondary)
        }
      }
      Card {
        step(1, "Open the extensions page") {
          HStack(spacing: 8) {
            ForEach(PanelModel.browsers, id: \.app) { browser in
              Button(browser.name) { model.openExtensionsPage(browser.app) }
                .buttonStyle(PillButtonStyle())
                .disabled(!PanelModel.isInstalled(browser.app))
            }
          }
        }
        Divider().padding(.leading, 48)
        step(2, "Turn on Developer mode") {
          Text("The switch is in the top-right corner of the page.")
            .font(.system(size: 12)).foregroundStyle(.secondary)
        }
        Divider().padding(.leading, 48)
        step(3, "Drag this folder onto the page") {
          if let url = model.extensionURL {
            HStack(spacing: 12) {
              DraggableFile(url: url, size: 44).frame(width: 44, height: 44)
              VStack(alignment: .leading, spacing: 4) {
                Text(url.lastPathComponent).font(.system(size: 12, weight: .medium))
                Button("Show in Finder") {
                  NSWorkspace.shared.activateFileViewerSelecting([url])
                }
                .buttonStyle(.link)
                .font(.system(size: 12))
              }
            }
          } else {
            Text("Open Codex Deck → Settings → Browser use to build the extension first.")
              .font(.system(size: 12)).foregroundStyle(.secondary)
          }
        }
      }
      Text("Or click Load unpacked and choose the folder. The extension connects to this Mac only.")
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  func step<Content: View>(_ number: Int, _ title: String, @ViewBuilder content: () -> Content)
    -> some View
  {
    HStack(alignment: .top, spacing: 12) {
      Text("\(number)")
        .font(.system(size: 12, weight: .bold))
        .foregroundStyle(.white)
        .frame(width: 22, height: 22)
        .background(Circle().fill(Color.accentColor))
      VStack(alignment: .leading, spacing: 6) {
        Text(title).font(.system(size: 13, weight: .semibold))
        content()
      }
      Spacer(minLength: 0)
    }
    .padding(14)
  }
}
