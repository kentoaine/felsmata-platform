import SwiftUI
import UniformTypeIdentifiers

struct AgentSettings: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showsIntroduction = false
    @State private var request = AgentRequest.context
    @State private var copied: String?

    private var agents: AgentConnections { store.agentConnections }
    private var server: AgentServer? { agents.server }

    var body: some View {
        SettingsPage(title: "AI エージェント") {
            Section {
                Button { showsIntroduction = true } label: {
                    Label("AIと始める", systemImage: "bubble.left.and.bubble.right")
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("settings-agent-introduction")
            } footer: {
                Text("つないで、あなたのことを聞かせてもらいます。途中の会話もここで続けられます。")
            }
            .listRowBackground(Theme.surface2)
            if server != nil {
                requests
            } else if agents.loadFailed || !agents.serverURL.isEmpty {
                Section {
                    Text(agents.loadFailed ? "接続を読み込めませんでした" : "接続先を確認できませんでした")
                        .foregroundStyle(Theme.text2)
                    Button("もう一度読み込む") { Task { await reload() } }
                        .dimmedWhenDisabled(agents.busy)
                }
                .listRowBackground(Theme.surface2)
            } else {
                ProgressView("接続先を読み込んでいます")
                    .listRowBackground(Theme.surface2)
            }
            if !agents.connections.isEmpty { connectionList }
        }
        .sheet(isPresented: $showsIntroduction) { IntroductionSheet() }
        .task { await reload() }
        .refreshable { await reload() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, !showsIntroduction { Task { await reload() } }
        }
    }

    private func reload() async {
        await agents.reload(offerPairingIfEmpty: false)
        if server != nil, !agents.connections.isEmpty { await store.refreshContext() }
    }

    private var requests: some View {
        Section {
            Picker("依頼", selection: $request) {
                ForEach(AgentRequest.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .accessibilityIdentifier("agent-request")
            VStack(alignment: .leading, spacing: 8) {
                Text(request.detail).font(.subheadline).foregroundStyle(Theme.text2)
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 24))
                layout {
                    copyButton("依頼文をコピー", text: request.prompt)
                    ShareLink(item: request.prompt) {
                        Label("共有", systemImage: "square.and.arrow.up").frame(minHeight: 44)
                    }
                    .buttonStyle(.borderless)
                }
                DisclosureGroup("依頼文を見る") {
                    Text(verbatim: request.prompt).foregroundStyle(Theme.text2).textSelection(.enabled)
                }
                .font(.footnote)
                .frame(minHeight: 44)
            }
        } header: {
            Text("つながったAIに頼む")
        } footer: {
            Text("コピーして、つないだAIに貼ってください。コピーだけでは実行されません。")
        }
        .listRowBackground(Theme.surface2)
    }

    private var connectionList: some View {
        Section {
            ForEach(agents.connections) { connection in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(verbatim: connection.clientName).font(.headline)
                        Spacer(minLength: 8)
                        Menu {
                            revokeButton(connection)
                        } label: {
                            Image(systemName: "ellipsis.circle")
                                .font(.title3)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("接続を管理")
                        .accessibilityHint(Text(verbatim: connection.clientName))
                        .dimmedWhenDisabled(agents.busy)
                    }
                    Text("接続日 \(connection.createdAt.formatted(date: .abbreviated, time: .shortened))")
                        .monospacedDigit().foregroundStyle(Theme.text2)
                    Text(connection.permissionSummary).foregroundStyle(Theme.text2)
                    Label {
                        Text(verbatim: connection.usesLink ? "このアプリでコピーした URL" : connection.redirectHost)
                    } icon: {
                        Image(systemName: connection.usesLink ? "link" : "arrow.uturn.backward")
                    }
                    .foregroundStyle(Theme.text2)
                    .accessibilityLabel(connection.usesLink ? "このアプリでコピーした URL で接続" : "戻り先 \(connection.redirectHost)")
                    if let read = connection.lastScheduleReadAt {
                        Text("予定の最終読み取り \(read.formatted(date: .abbreviated, time: .shortened))")
                            .monospacedDigit().foregroundStyle(Theme.text2)
                    } else {
                        Text("予定の読み取り記録なし").foregroundStyle(Theme.text2)
                    }
                }
                .font(.footnote)
                .swipeActions(allowsFullSwipe: false) {
                    revokeButton(connection)
                }
            }
            if agents.revokeFailed { Text("取り消せませんでした。もう一度試してください").foregroundStyle(Theme.text2) }
            DisclosureGroup("許可したAIにできること") {
                Text(AgentPrompts.sharing).font(.footnote).foregroundStyle(Theme.text2)
            }
        } header: {
            Text(agents.loadFailed ? "前回確認した接続" : "つながっている AI")
        } footer: {
            Text(AgentPrompts.reconnect)
        }
        .listRowBackground(Theme.surface2)
    }

    private func revokeButton(_ connection: McpConnection) -> some View {
        Button("取り消す", role: .destructive) {
            Task { await agents.revoke(connection.id) }
        }
        .dimmedWhenDisabled(agents.busy)
    }

    private func copyButton(_ title: String, text: String) -> some View {
        AgentCopyButton(title: title, text: text, copied: copied == text) { copied = text }
    }
}

/// 鍵つきの URL を使えない AI のための、ブラウザで許可する道。
struct BrowserConnectView: View {
    @Environment(Store.self) private var store
    @State private var copied: String?
    @State private var copiedCode = false
    @State private var waiting = false

    private var agents: AgentConnections { store.agentConnections }

    var body: some View {
        SettingsPage(title: "ブラウザでつなぐ") {
            if let server = agents.server {
                setup(server)
            } else if agents.busy {
                ProgressView("接続先を確認中").listRowBackground(Theme.surface2)
            } else {
                Button("もう一度読み込む") { Task { await agents.reload(offerPairingIfEmpty: false) } }
                    .listRowBackground(Theme.surface2)
            }
        }
    }

    @ViewBuilder private func setup(_ server: AgentServer) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text("AIの MCP の設定に、この URL を足します。方式は Streamable HTTP と OAuth、範囲は schedule と context です。")
                    .font(.subheadline).foregroundStyle(Theme.text2)
                command(server.url, title: "URL をコピー")
            }
        } header: {
            step(1, "接続先を追加")
        }
        .listRowBackground(Theme.surface2)
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text("PCでAIと戻り先を確認します。「追加できるもの」に下準備があれば schedule と context が含まれます。コードはFELSMATAの認可画面だけに入力し、AIには渡さないでください。")
                    .font(.subheadline).foregroundStyle(Theme.text2)
                TimelineView(.explicit(agents.updateDates(from: .now))) { context in
                    VStack(alignment: .leading, spacing: 8) { pairingRow }
                        .onChange(of: context.date, initial: true) { _, date in agents.expirePairing(at: date) }
                }
                .onChange(of: agents.pairing) {
                    copiedCode = false
                    waiting = false
                }
            }
            Button {
                Task {
                    let original = agents.connections.map(\.id)
                    await agents.reload(offerPairingIfEmpty: false)
                    waiting = !agents.loadFailed && original == agents.connections.map(\.id)
                }
            } label: {
                Label("接続を確認", systemImage: "arrow.clockwise").frame(minHeight: 44)
            }
            .dimmedWhenDisabled(agents.busy)
            .accessibilityIdentifier("agent-check-connection")
            if waiting {
                Text("新しい接続はまだありません。PCの認可画面で許可したら、もう一度確認してください。")
                    .font(.subheadline).foregroundStyle(Theme.text2)
            }
            DisclosureGroup("MCPで許可すること") {
                Text(AgentPrompts.sharing).font(.subheadline).foregroundStyle(Theme.text2)
            }
            .frame(minHeight: 44)
        } header: {
            step(2, "許可する範囲を確認")
        }
        .listRowBackground(Theme.surface2)
    }

    private func command(_ value: String, title: String) -> some View {
        Group {
            Text(verbatim: value)
                .font(.footnote.monospaced())
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            AgentCopyButton(title: title, text: value, copied: copied == value) { copied = value }
        }
    }

    private func step(_ number: Int, _ title: String) -> some View {
        Label {
            Text(title).font(.headline)
        } icon: {
            Image(systemName: "\(number).circle.fill").foregroundStyle(Theme.lavender)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("手順\(number)、\(title)")
    }

    @ViewBuilder private var pairingRow: some View {
        switch agents.pairing {
        case .available(let offer):
            Button {
                agents.expirePairing(at: .now)
                guard case .available(let valid) = agents.pairing else { return }
                UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: valid.code]],
                                              options: [.localOnly: true, .expirationDate: valid.expiresAt])
                copiedCode = true
            } label: {
                HStack(spacing: 12) {
                    Text(verbatim: offer.code)
                        .font(.title.bold().monospaced())
                        .lineLimit(1).minimumScaleFactor(0.5)
                    Image(systemName: copiedCode ? "checkmark" : "doc.on.doc")
                }
                .frame(minHeight: 44)
            }
            .buttonStyle(.borderless)
            .privacySensitive()
            .accessibilityLabel(copiedCode ? "確認コードをコピーしました" : "確認コードをコピー")
            .accessibilityValue(offer.code.map(String.init).joined(separator: " "))
            Text("\(offer.expiresAt.formatted(date: .omitted, time: .shortened)) まで・1回限り")
                .monospacedDigit().font(.footnote).foregroundStyle(Theme.text2)
        case .idle:
            PairingButton(title: "確認コードを出す")
        case .issuing:
            ProgressView("確認コードを発行中")
        case .expired, .failed:
            Text(agents.pairing == .expired ? "期限が切れました" : "確認コードを出せませんでした")
                .font(.footnote).foregroundStyle(Theme.text2)
            PairingButton(title: "確認コードを出し直す")
        }
    }
}

private struct PairingButton: View {
    @Environment(Store.self) private var store
    let title: String

    var body: some View {
        let agents = store.agentConnections
        Button {
            Task { await agents.startPairing() }
        } label: {
            Label(title, systemImage: "key").frame(minHeight: 44)
        }
        .buttonStyle(.borderless)
        .dimmedWhenDisabled(agents.busy)
    }
}

struct AgentCopyButton: View {
    let title: String
    let text: String
    let copied: Bool
    var lifetime: TimeInterval?
    let didCopy: () -> Void

    var body: some View {
        Button {
            let expires = lifetime.map { Date.now.addingTimeInterval($0) }
            UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: text]],
                                          options: expires.map { [.expirationDate: $0] } ?? [:])
            didCopy()
        } label: {
            Label(copied ? "コピーしました" : title, systemImage: copied ? "checkmark" : "doc.on.doc")
                .frame(minHeight: 44)
        }
        .buttonStyle(.borderless)
    }
}
