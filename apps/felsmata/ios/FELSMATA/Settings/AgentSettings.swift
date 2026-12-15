import SwiftUI

struct AgentSettings: View {
    @Environment(Store.self) private var store
    @State private var serverURL = ""
    @State private var connections: [McpConnection] = []
    @State private var pairing: McpPairing?
    @State private var copied: String?

    var body: some View {
        SettingsPage(title: "AIエージェント") {
            Section {
                step(1, "MUSE に接続を頼む", AgentPrompts.connect(serverURL))
                step(2, "Connect を押し、確認コードを入れる", nil)
                pairingRow
                step(3, "定期実行を頼む", AgentPrompts.schedule)
            } header: {
                Text("MUSE につなぐ")
            } footer: {
                Text(AgentPrompts.sharing)
            }
            .listRowBackground(Theme.surface2)

            Section("つながっている AI") {
                if connections.isEmpty { Text("まだありません").foregroundStyle(Theme.text3) }
                ForEach(connections) { connection in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: connection.clientName).font(.system(size: 16, weight: .semibold))
                        Text(lastUsed(connection)).font(.footnote).foregroundStyle(Theme.text3)
                    }
                    .swipeActions {
                        Button("取り消す", role: .destructive) { revoke(connection) }
                    }
                }
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
    }

    private func step(_ number: Int, _ title: String, _ prompt: String?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label {
                Text(title).font(.system(size: 15, weight: .semibold))
            } icon: {
                Image(systemName: "\(number).circle.fill").foregroundStyle(Theme.lavender)
            }
            if let prompt {
                Text(verbatim: prompt)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .textSelection(.enabled)
                copyButton(prompt)
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private var pairingRow: some View {
        if let pairing, pairing.expiresAt > .now {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: pairing.code)
                    .font(.system(size: 32, weight: .bold).monospaced())
                    .textSelection(.enabled)
                    .accessibilityLabel(pairing.code.map(String.init).joined(separator: " "))
                Text("\(pairing.expiresAt.formatted(date: .omitted, time: .shortened)) まで・1回だけ使えます")
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            }
        } else {
            Button {
                Task { pairing = try? await store.api.send("POST", "/v1/mcp/pairing", [String: String]()) }
            } label: {
                Label("確認コードを出す", systemImage: "key")
            }
        }
    }

    private func copyButton(_ text: String) -> some View {
        Button {
            UIPasteboard.general.string = text
            copied = text
        } label: {
            Label(copied == text ? "コピーしました" : "コピー", systemImage: copied == text ? "checkmark" : "doc.on.doc")
                .font(.system(size: 14, weight: .semibold))
        }
        .buttonStyle(.borderless)
    }

    private func lastUsed(_ connection: McpConnection) -> String {
        guard let at = connection.lastUsedAt else { return "まだ使われていません" }
        return "最後に使われた: \(at.formatted(.relative(presentation: .named)))"
    }

    private func revoke(_ connection: McpConnection) {
        connections.removeAll { $0.id == connection.id }
        Task {
            try? await store.api.delete("/v1/mcp/connections/\(connection.id.uuidString)")
            await reload()
        }
    }

    private func reload() async {
        guard let response: McpConnectionsResponse = try? await store.api.get("/v1/mcp/connections") else { return }
        serverURL = response.serverUrl
        connections = response.connections
    }
}

enum AgentPrompts {
    static let sharing = "MUSE は作業予定とタスクを読み、Inbox に候補を追加できます。結果は MUSE から届き、アプリには戻りません。健康の数値や通話の内容は渡しません。"

    static let schedule = "毎朝7時・昼12時・夜21時に FELSMATA の get_schedule を読んで。"
        + "新しい作業や締切が近いタスクに役立つリサーチやたたき台を、始める前に私へ届けて。"
        + "時刻が決まった作業は開始前にリマインドして。予定が変わったらリマインドも直し、終わったりなくなったりしたら取り消して。"
        + "変化がなければ連絡しなくていい。"

    static func connect(_ serverURL: String) -> String {
        "FELSMATA のカスタムコネクタを作って。サーバー URL は \(serverURL.isEmpty ? "（読み込み中）" : serverURL)。"
            + "Streamable HTTP の MCP サーバーで、認証は OAuth。会話の中でキーや合言葉を求めず、Connect の画面で認可して。"
            + "つながったら道具の一覧を見せて。"
    }
}
