import SwiftUI

struct IdleChecksView: View {
  @ObservedObject var model: PanelModel
  @State private var draft = IdleChecks()

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Button { model.page = .main } label: { Label("Back", systemImage: "chevron.left") }
        .buttonStyle(.plain)
      Text("Desktop idle checks").font(.headline)
      Text("A quiet period of 0 disables that check. A maximum wait of 0 checks immediately. Times are in milliseconds.")
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      Card {
        policy("Show a window", $draft.show)
        Divider()
        policy("Activate an app", $draft.activate)
        Divider()
        policy("Send system input", $draft.systemInput)
      }
      HStack {
        Button("Restore defaults") { draft = IdleChecks() }
        Spacer()
        Button("Save") {
          model.update { $0.idleChecks = draft }
          model.page = .main
        }
        .buttonStyle(.borderedProminent)
      }
    }
    .onAppear { draft = model.settings.idleChecks ?? IdleChecks() }
  }

  private func policy(_ title: String, _ value: Binding<IdlePolicy>) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title).fontWeight(.medium)
      Picker("Watch", selection: value.events) {
        Text("Keyboard").tag(IdlePolicy.Events.keyboard)
        Text("Keyboard and pointer").tag(IdlePolicy.Events.all)
      }
      Stepper("Quiet period: \(value.wrappedValue.quietForMs) ms", value: value.quietForMs, in: 0...10000, step: 100)
      Stepper("Maximum wait: \(value.wrappedValue.maxWaitMs) ms", value: value.maxWaitMs, in: 0...30000, step: 100)
    }.padding(12)
  }
}
