import AppKit
import SwiftUI

/// "Other agents": switches that add the helper's MCP servers to Claude
/// Code, ChatGPT (Codex), Kimi Code, Antigravity and the Antigravity CLI,
/// and the way to manual setup for any other agent.
struct AgentsView: View {
  @ObservedObject var model: PanelModel

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        BackButton { model.page = .main }
        Spacer()
        if model.agents.isEmpty { ProgressView().controlSize(.small) }
      }
      PageTitle(
        title: "Other agents",
        detail: "Give other AI assistants on this Mac the apps and browser tools Codex uses.")
      PanelSection(title: "Automatic connection") {
        Card {
          ForEach(Array(AgentDefinition.all.enumerated()), id: \.element.id) { index, agent in
            if index > 0 { Divider().padding(.leading, 56) }
            AgentRow(agent: agent, model: model)
          }
        }
      }
      PanelSection(title: "Manual setup") {
        Card {
          Button {
            model.page = .manualSetup
          } label: {
            HStack(spacing: 12) {
              Image(systemName: "doc.on.clipboard")
                .font(.system(size: 16, weight: .medium))
                .frame(width: 30, height: 30)
              VStack(alignment: .leading, spacing: 2) {
                Text("Another agent").font(.system(size: 14, weight: .semibold))
                Text("Send it the MCP setup instructions to connect.")
                  .font(.system(size: 12)).foregroundStyle(.secondary)
              }
              Spacer(minLength: 8)
              Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
      Footnote(
        text: model.restartReminder.map {
          "Connected. Quit and reopen \($0), then tell it what you want to do."
        } ?? "After you connect an assistant, quit and reopen it, then tell it what you want to do.")
      if model.deck.browserMCP == nil {
        Footnote(
          text:
            "Browser control is added once Codex Deck has run on this Mac. Switch an assistant off and on again then."
        )
      }
    }
  }
}

struct AgentRow: View {
  let agent: AgentDefinition
  @ObservedObject var model: PanelModel

  private var status: AgentStatus? { model.agents[agent.id] }
  private var busy: Bool { model.busyAgents.contains(agent.id) }
  private var installed: Bool { status?.installed ?? true }

  private var detail: (text: String, problem: Bool) {
    if let error = model.agentErrors[agent.id] { return (error, true) }
    guard let status else { return ("Checking…", false) }
    if let error = status.error { return (error, true) }
    if !status.installed { return ("Not found on this Mac", false) }
    let state =
      status.connected
      ? "Connected"
      : status.partial ? "Partly connected: switch on to finish" : "Installed on this Mac"
    let shared = status.sharesSettingsWith.compactMap { id in
      AgentDefinition.all.first { $0.id == id }?.title
    }
    guard !shared.isEmpty else { return (state, false) }
    return ("\(state) · shares settings with \(shared.joined(separator: ", "))", false)
  }

  var body: some View {
    HStack(spacing: 12) {
      AgentIcon(agent: agent)
      VStack(alignment: .leading, spacing: 2) {
        Text(agent.title).font(.system(size: 14, weight: .semibold))
        Text(detail.text)
          .font(.system(size: 12))
          .foregroundStyle(detail.problem ? Color.red : Color.secondary)
          .fixedSize(horizontal: false, vertical: true)
          .lineLimit(4)
      }
      Spacer(minLength: 8)
      if busy {
        ProgressView().controlSize(.small).frame(width: 36)
      } else {
        Toggle(
          agent.title,
          isOn: Binding(
            get: { status?.connected ?? false },
            set: { model.setAgent(agent, on: $0) })
        )
        .toggleStyle(DeckSwitchStyle())
        .disabled(status == nil || !installed)
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 11)
    .opacity(installed ? 1 : 0.55)
    .help(agent.configPath)
  }
}

/// The agent's app icon when it is installed (with a terminal badge for
/// command-line agents), else a symbol.
struct AgentIcon: View {
  let agent: AgentDefinition
  private static var cache: [AgentID: NSImage] = [:]

  private static func image(for agent: AgentDefinition) -> NSImage? {
    if let cached = cache[agent.id] { return cached }
    for id in agent.iconBundleIDs {
      if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) {
        let image = NSWorkspace.shared.icon(forFile: url.path)
        cache[agent.id] = image
        return image
      }
    }
    return nil
  }

  var body: some View {
    ZStack(alignment: .bottomTrailing) {
      if let image = Self.image(for: agent) {
        Image(nsImage: image).resizable().interpolation(.high)
      } else {
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(Color.primary.opacity(0.08))
          .overlay(
            Image(systemName: agent.isCLI ? "terminal" : "sparkles")
              .font(.system(size: 14, weight: .medium)))
      }
      if agent.isCLI, Self.image(for: agent) != nil {
        Image(systemName: "terminal.fill")
          .font(.system(size: 8, weight: .bold))
          .foregroundStyle(.white)
          .frame(width: 15, height: 15)
          .background(Circle().fill(Color.black.opacity(0.75)))
          .offset(x: 3, y: 3)
      }
    }
    .frame(width: 30, height: 30)
  }
}

/// The MCP servers as JSON, and instructions to paste into any other agent.
struct ManualSetupView: View {
  @ObservedObject var model: PanelModel
  @State private var copied: String?

  var body: some View {
    let servers = model.servers
    let json = HelperServers.configJSON(servers)
    VStack(alignment: .leading, spacing: 12) {
      BackButton { model.page = .agents }
      PageTitle(
        title: "Manual setup",
        detail:
          "Any agent that supports MCP can use these tools. Send it the instructions, or add the servers to its MCP settings yourself."
      )
      Card {
        ScrollView {
          Text(json)
            .font(.system(size: 11, design: .monospaced))
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
        }
        .frame(height: 170)
      }
      HStack(spacing: 8) {
        Button(copied == "instructions" ? "Copied" : "Copy instructions") {
          copy(HelperServers.instructions(servers), as: "instructions")
        }
        .buttonStyle(PillButtonStyle(prominent: true))
        Button(copied == "json" ? "Copied" : "Copy JSON") { copy(json, as: "json") }
          .buttonStyle(PillButtonStyle())
        Spacer()
      }
      if model.deck.browserMCP == nil {
        Footnote(text: "Browser control is added once Codex Deck has run on this Mac.")
      }
    }
  }

  private func copy(_ text: String, as kind: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    copied = kind
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
      if copied == kind { copied = nil }
    }
  }
}

struct BackButton: View {
  var action: () -> Void
  var body: some View {
    Button(action: action) {
      Label("Back", systemImage: "chevron.left").font(.system(size: 13, weight: .medium))
    }
    .buttonStyle(.plain)
  }
}

struct PageTitle: View {
  var title: String
  var detail: String
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title).font(.system(size: 15, weight: .semibold))
      Text(detail)
        .font(.system(size: 12))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

struct PanelSection<Content: View>: View {
  var title: String
  @ViewBuilder var content: Content
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(.secondary)
      content
    }
  }
}

struct Footnote: View {
  var text: String
  var body: some View {
    Text(text)
      .font(.system(size: 11))
      .foregroundStyle(.secondary)
      .fixedSize(horizontal: false, vertical: true)
  }
}
