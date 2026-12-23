import SwiftUI

struct AgentSettings: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    private var agents: AgentConnections { store.agentConnections }

    var body: some View {
        TimelineView(.explicit(agents.updateDates(from: .now))) { context in
            SettingsPage(title: "AI エージェント") {
                if agents.loadFailed {
                    Section {
                        Text("接続を読み込めませんでした").foregroundStyle(Theme.text2)
                        Button("もう一度読み込む") { Task { await agents.reload() } }
                            .dimmedWhenDisabled(agents.busy)
                    }
                    .listRowBackground(Theme.surface2)
                }
                Section {
                    if agents.connections.isEmpty || agents.pairing != .idle {
                        AgentSetup()
                    } else {
                        AgentPairingButton(title: "新しくつなぐ")
                    }
                } footer: {
                    Text(AgentPrompts.sharing)
                }
                .listRowBackground(Theme.surface2)
                if !agents.connections.isEmpty {
                    connectionList(at: context.date)
                }
                AgentInputSettings()
                if !agents.connections.contains(where: { $0.scheduleStatus(at: context.date) == .possiblyStopped }) {
                    Section {
                        scheduleButton()
                    }
                    .listRowBackground(Theme.surface2)
                }
            }
            .onChange(of: context.date, initial: true) { _, date in
                agents.expirePairing(at: date)
            }
        }
        .task {
            await agents.reload()
            await store.refreshContext()
        }
        .refreshable { await agents.reload() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await agents.reload() } }
        }
    }

    private func connectionList(at now: Date) -> some View {
        Section {
            ForEach(agents.connections) { connection in
                let status = connection.scheduleStatus(at: now)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: connection.clientName).font(.headline)
                    Label {
                        Text(verbatim: connection.redirectHost)
                    } icon: {
                        Image(systemName: "arrow.uturn.backward")
                    }
                    .foregroundStyle(Theme.text2)
                    .accessibilityLabel("戻り先 \(connection.redirectHost)")
                    statusLabel(status)
                    if let read = connection.lastScheduleReadAt {
                        Text("最終読み取り \(read.formatted(date: .abbreviated, time: .shortened))")
                            .monospacedDigit().foregroundStyle(Theme.text2)
                    }
                    if status == .possiblyStopped { scheduleButton(isRetry: true) }
                }
                .font(.footnote)
                .swipeActions {
                    Button("取り消す", role: .destructive) {
                        Task { await agents.revoke(connection.id) }
                    }
                    .dimmedWhenDisabled(agents.busy)
                }
            }
            if agents.revokeFailed { Text("取り消せませんでした。もう一度試してください").foregroundStyle(Theme.text2) }
        } header: {
            Text("つながっている AI")
        } footer: {
            Text(AgentPrompts.reconnect)
        }
        .listRowBackground(Theme.surface2)
    }

    @ViewBuilder private func statusLabel(_ status: McpConnection.ScheduleStatus) -> some View {
        switch status {
        case .waiting:
            Label("予定の読み取り待ち", systemImage: "hourglass").foregroundStyle(Theme.text2)
        case .active:
            Label("動いています", systemImage: "checkmark.circle.fill").foregroundStyle(Theme.action)
        case .possiblyStopped:
            Label("止まっているかもしれません", systemImage: "pause.circle").foregroundStyle(Theme.blue)
        }
    }

    private func scheduleButton(isRetry: Bool = false) -> some View {
        CopyButton(title: isRetry ? "定期実行を頼み直す文をコピー" : "定期実行だけの依頼をコピー",
                   text: agents.serverURL.isEmpty ? nil : AgentPrompts.schedule)
    }
}
