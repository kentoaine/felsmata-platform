import SwiftUI

struct AgentPreparationSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    let taskID: UUID
    let actionID: UUID
    @State private var copied = false
    @State private var status = Status.initial

    private enum Status {
        case initial, refreshing, refreshFailed, ready, saving, saveFailed, cancelled
    }

    private var agents: AgentConnections { store.agentConnections }
    private var checking: Bool { status == .initial || status == .refreshing || agents.busy }
    private var busy: Bool { checking || status == .saving || store.editingTrees.contains(taskID) }
    private var available: [McpConnection] { checking ? [] : store.preparationConnections }
    private var canRequest: Bool {
        !checking && status != .refreshFailed && store.canQueuePreparation
    }

    var body: some View {
        NavigationStack {
            SettingsPage(title: "この一歩の下準備") {
                if let task = store.task(taskID), let action = task.pendingAction(actionID) {
                    Section {
                        Text(action.title).font(.headline)
                        PreparationLink(node: action)
                        if status == .cancelled && action.canReceivePreparation && !action.awaitingPreparation {
                            Text("依頼を取り消しました。").foregroundStyle(Theme.text2)
                        }
                        if status == .saveFailed && action.canReceivePreparation {
                            Text("変更を確認できませんでした。最新の状態を確認してください。").foregroundStyle(Theme.text2)
                        } else if status == .refreshFailed {
                            Text("最新の作業を取得できませんでした。").foregroundStyle(Theme.text2)
                        }
                    } header: { Text(task.title) }
                    .listRowBackground(Theme.surface2)

                    if let prompt = AgentRequest.preparation(for: action) {
                        let showRequest = action.awaitingPreparation || canRequest
                        if showRequest { requestSection(requested: action.awaitingPreparation) }
                        if !available.isEmpty { directSection(prompt, folded: showRequest) }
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

    private func requestSection(requested: Bool) -> some View {
        Section {
            Text("下準備を許可したすべての対応AIが、次の確認時にこの一歩を読めます。依頼だけではAIは起動しません。")
                .font(.subheadline)
            if status == .saving {
                ProgressView("保存中").frame(minHeight: 44)
            } else {
                Button {
                    saveRequest(!requested)
                } label: {
                    Label(requested ? "依頼を取り消す" : "この一歩の下準備を頼む",
                          systemImage: requested ? "arrow.uturn.backward" : "doc.text.magnifyingglass")
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier(requested ? "cancel-preparation-request" : "queue-preparation-request")
                .dimmedWhenDisabled(busy)
            }
        } footer: {
            Text("資料が届くまで予定は減りません。")
            if requested {
                Text("取り消しても、AIの作業が続いたり、読み取った情報が残ったりすることがあります。")
            }
        }
        .listRowBackground(Theme.surface2)
    }

    private func directSection(_ prompt: String, folded: Bool) -> some View {
        Section {
            if folded {
                DisclosureGroup("依頼文をコピーして直接頼む") { directRequest(prompt) }
                    .frame(minHeight: 44)
            } else {
                directRequest(prompt)
            }
        }
        .listRowBackground(Theme.surface2)
    }

    @ViewBuilder private func directRequest(_ prompt: String) -> some View {
        Text("接続したAIに貼ると、この一歩と親の目標・締切を読んで資料を探します。選んだ要点とリンクだけをここに残せます。")
            .font(.subheadline)
        AgentCopyButton(title: "依頼文をコピー", text: prompt, copied: copied, lifetime: 600) { copied = true }
            .accessibilityIdentifier("copy-preparation-request")
        Text("コピーするのは依頼文と一歩のIDです。コピーだけでは実行されません。")
            .font(.footnote).foregroundStyle(Theme.text2)
        DisclosureGroup("依頼文を見る") {
            Text(verbatim: prompt).textSelection(.enabled).foregroundStyle(Theme.text2)
        }
        .font(.footnote)
        .frame(minHeight: 44)
    }

    private var connectionSection: some View {
        Section {
            if checking {
                ProgressView("接続を確認中")
            } else if agents.loadFailed {
                Text("接続を確認できませんでした。")
            } else if available.isEmpty {
                Text("Claude Code や Codex などで、予定と下準備の両方を許可した接続を使います。")
            } else {
                let hasQueue = store.canQueuePreparation
                ForEach(available) { connection in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: connection.clientName)
                        if !connection.usesLink {
                            Text(verbatim: connection.redirectHost).font(.footnote).foregroundStyle(Theme.text2)
                        }
                        if hasQueue && connection.canQueuePreparation != true {
                            Text("依頼文のコピーのみ").font(.footnote).foregroundStyle(Theme.text2)
                        }
                    }
                }
            }
            NavigationLink("AIの接続設定") { AgentSettings() }
                .disabled(status == .saving)
            Button {
                Task { await refresh() }
            } label: {
                Label(checking ? "確認中" : "最新の状態を確認", systemImage: "arrow.clockwise")
                    .frame(minHeight: 44)
            }
            .dimmedWhenDisabled(busy)
        } header: { Text("下準備を頼めるAI") }
        .listRowBackground(Theme.surface2)
    }

    private func refresh() async {
        guard status != .refreshing, status != .saving else { return }
        status = .refreshing
        await agents.reload(offerPairingIfEmpty: false)
        status = await store.reloadTree(taskID) ? .ready : .refreshFailed
    }

    private func saveRequest(_ requested: Bool) {
        guard !busy, !requested || canRequest else { return }
        status = .saving
        Task {
            do {
                try await store.editTree(.edit(actionID, TaskNodePatch(prepRequested: requested)), in: taskID)
            } catch {
                guard store.task(taskID)?.pendingAction(actionID)?.prepRequested == requested else {
                    await agents.reload(offerPairingIfEmpty: false)
                    status = .saveFailed
                    return
                }
            }
            status = requested ? .ready : .cancelled
        }
    }
}
