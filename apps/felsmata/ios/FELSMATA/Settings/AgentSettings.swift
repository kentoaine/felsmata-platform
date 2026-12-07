import SwiftUI

struct AgentSettings: View {
    @Environment(Store.self) private var store
    @State private var keys: [McpKeyRow] = []
    @State private var label = ""
    @State private var created: McpKeyCreated?

    var body: some View {
        SettingsPage(title: "AIエージェント") {
            Section {
                TextField("名前（例: Dots）", text: $label)
                Button("接続用のキーを発行") {
                    Task {
                        created = try? await store.api.send("POST", "/v1/mcp/keys", ["label": label])
                        label = ""
                        await reload()
                    }
                }
                .disabled(label.trimmingCharacters(in: .whitespaces).isEmpty)
            } footer: {
                Text("ほかの AI エージェントが、タスクの一覧・今日の余裕の段階・下ごしらえの依頼を読めるようにします。健康の数値は渡しません。")
            }
            .listRowBackground(Theme.surface2)
            if let created {
                Section {
                    LabeledContent("URL") { Text(created.endpoint).font(.footnote).textSelection(.enabled) }
                    LabeledContent("キー") { Text(created.key).font(.footnote.monospaced()).textSelection(.enabled) }
                    Button("キーをコピー") { UIPasteboard.general.string = created.key }
                } footer: {
                    Text("キーはいまだけ表示されます。エージェント側の MCP サーバー設定に、URL と Authorization: Bearer キー を入れてください。")
                }
                .listRowBackground(Theme.surface2)
            }
            Section("発行済み") {
                if keys.isEmpty { Text("まだありません").foregroundStyle(Theme.text3) }
                ForEach(keys) { key in
                    LabeledContent(key.label, value: key.lastUsedAt == nil ? "未使用" : "使用中")
                }
                .onDelete { offsets in
                    let removed = offsets.map { keys[$0] }
                    keys.remove(atOffsets: offsets)
                    Task {
                        for key in removed { try? await store.api.delete("/v1/mcp/keys/\(key.id.uuidString.lowercased())") }
                    }
                }
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
    }

    private func reload() async {
        let response: McpKeysResponse? = try? await store.api.get("/v1/mcp/keys")
        keys = response?.keys ?? []
    }
}
