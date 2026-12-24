import SwiftUI

struct AgentPreparationSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    let taskID: UUID
    let actionID: UUID
    @State private var copied = false
    @State private var refreshing = false
    @State private var refreshFailed = false
    @State private var checked = false

    private var agents: AgentConnections { store.agentConnections }
    private var available: [McpConnection] {
        guard checked, !agents.loadFailed, !agents.busy,
              AgentServer(agents.serverURL, apiBaseURL: store.api.baseURL) != nil else { return [] }
        return agents.connections.filter { $0.canPrepare == true }
    }

    var body: some View {
        NavigationStack {
            SettingsPage(title: "この一歩の下準備") {
                if let task = store.task(taskID), let action = task.pendingAction(actionID) {
                    Section {
                        Text(action.title).font(.headline)
                        if action.preparation != nil { PreparationLink(node: action) }
                    } header: { Text(task.title) }
                    .listRowBackground(Theme.surface2)

                    if let prompt = AgentRequest.preparation(for: action) {
                        requestSection(prompt)
                        connectionSection
                    }
                } else {
                    Text("この一歩は完了したか、計画が変わりました。")
                        .listRowBackground(Theme.surface2)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
            }
            .task { await refresh() }
            .onChange(of: phase) { _, next in
                if next == .active { Task { await refresh() } }
            }
        }
    }

    @ViewBuilder
    private func requestSection(_ prompt: String) -> some View {
        if !available.isEmpty {
            Section {
                Text("接続したAIに依頼文を貼ると、この一歩と親の目標・締切を読んで資料を探します。選んだ要点とリンクだけをここに残せます。")
                    .font(.subheadline)
                AgentCopyButton(title: "依頼文をコピー", text: prompt, copied: copied, lifetime: 600) { copied = true }
                    .accessibilityIdentifier("copy-preparation-request")
                DisclosureGroup("依頼文を見る") {
                    Text(verbatim: prompt).textSelection(.enabled).foregroundStyle(Theme.text2)
                }
                .font(.footnote)
                .frame(minHeight: 44)
            } footer: {
                Text("コピーするのは依頼文と一歩のIDです。コピーだけでは実行されません。")
            }
            .listRowBackground(Theme.surface2)
        }
    }

    private var connectionSection: some View {
        Section {
            if !checked || agents.busy {
                ProgressView("接続を確認中")
            } else if agents.loadFailed {
                Text("接続を確認できませんでした。")
            } else if available.isEmpty {
                Text("Claude Code や Codex などで、予定と下準備の両方を許可した接続を使います。")
            } else {
                ForEach(available) { connection in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: connection.clientName)
                        Text(verbatim: connection.redirectHost).font(.footnote).foregroundStyle(Theme.text2)
                    }
                }
            }
            NavigationLink("AIの接続設定") { AgentSettings() }
            if refreshFailed { Text("最新の作業を取得できませんでした。").foregroundStyle(Theme.text2) }
            Button {
                Task { await refresh() }
            } label: {
                Label(refreshing ? "確認中" : "届いた資料を確認", systemImage: "arrow.clockwise")
                    .frame(minHeight: 44)
            }
            .dimmedWhenDisabled(refreshing || agents.busy)
        } header: { Text("下準備を頼めるAI") }
        .listRowBackground(Theme.surface2)
    }

    private func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        await agents.reload(offerPairingIfEmpty: false)
        checked = true
        refreshFailed = !(await store.reloadTree(taskID))
    }
}
