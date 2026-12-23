import SwiftUI

/// 普段の AI をつなぎ、すでに話してあることを受け取る。つながなくても先へ進める。
struct OnboardingAgent: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    private var agents: AgentConnections { store.agentConnections }

    var body: some View {
        TimelineView(.explicit(agents.updateDates(from: .now))) { context in
            VStack(alignment: .leading, spacing: 14) {
                if agents.loadFailed {
                    Button("もう一度読み込む") { Task { await agents.reload() } }.frame(minHeight: 44)
                } else if agents.connections.isEmpty {
                    AgentSetup()
                } else {
                    ForEach(agents.connections) { connection in
                        Label {
                            Text(verbatim: connection.clientName)
                        } icon: {
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.action)
                        }
                        .font(.headline)
                    }
                    if store.receivedCount > 0 {
                        Text("\(store.receivedCount)件届きました").monospacedDigit().foregroundStyle(Theme.text2)
                    }
                }
                Text(AgentPrompts.sharing).font(.footnote).foregroundStyle(Theme.text2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .card()
            .onChange(of: context.date, initial: true) { _, date in agents.expirePairing(at: date) }
        }
        .task { await receive() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await receive() } }
        }
    }

    private func receive() async {
        await agents.reload()
        if !agents.connections.isEmpty { await store.receiveAgentInput() }
    }
}
