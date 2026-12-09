import SwiftUI

/// Muse などの外部 AI に、集中の前の下ごしらえを任せる。つなぐ手順・確認コード・定期実行の頼み文・接続の取り消し。
struct AgentSettings: View {
    @Environment(Store.self) private var store
    @State private var serverURL = ""
    @State private var connections: [McpConnection] = []
    @State private var pairing: McpPairing?
    @State private var copied: String?

    var body: some View {
        SettingsPage(title: "AIエージェント") {
            Section {
                step(1, "Muse に頼む", AgentPrompts.connect(serverURL))
                step(2, "Connect を押し、確認コードを入れる", nil)
                pairingRow
                step(3, "定期実行を頼む", AgentPrompts.schedule)
            } header: {
                Text("Muse につなぐ")
            } footer: {
                Text("渡すのはタスクの題名・ゴール・締切・一歩、今日の集中の時刻、余裕の段階、下ごしらえの依頼です。睡眠や心拍の数値は渡しません。")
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
            try? await store.api.delete("/v1/mcp/connections/\(connection.id.uuidString.lowercased())")
            await reload()
        }
    }

    private func reload() async {
        guard let response: McpConnectionsResponse = try? await store.api.get("/v1/mcp/connections") else { return }
        serverURL = response.serverUrl
        connections = response.connections
    }
}

/// Muse にそのまま貼る頼み文。
enum AgentPrompts {
    static func connect(_ serverURL: String) -> String {
        "FELSMATA のカスタムコネクタを作って。サーバー URL は \(serverURL.isEmpty ? "（読み込み中）" : serverURL)。"
            + "Streamable HTTP の MCP サーバーで、認証は OAuth。会話の中でキーや合言葉を求めず、Connect の画面で認可して。"
            + "つながったら道具の一覧を見せて。"
    }

    static let schedule = "毎朝7時と、その後22時まで1時間おきに、FELSMATA の claim_prep_requests で下ごしらえの依頼を確認して。"
        + "依頼があれば、タスクと一歩に合う資料を調べ、開始時刻までに complete_prep_request で要点（3つ以内）・資料の URL・最初に手をつけることを返して。"
        + "依頼がなければ何もせず、私への連絡もしなくていい。"
}
