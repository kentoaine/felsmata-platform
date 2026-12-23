import SwiftUI

/// AI から届いた物をすぐ使うかの設定と、いま使っている物の一覧。
struct AgentInputSettings: View {
    @Environment(Store.self) private var store
    @State private var saving = false
    @State private var failed = false

    private var uses: Bool { store.profile?.agentInputSince != nil }

    var body: some View {
        Section {
            Toggle("届いたことをすぐ使う", isOn: Binding(get: { uses }, set: save))
                .tint(Theme.fill)
                .dimmedWhenDisabled(saving)
                .accessibilityIdentifier("uses-agent-input")
            if failed { Text("保存できませんでした。もう一度試してください").font(.footnote).foregroundStyle(Theme.text2) }
        } footer: {
            Text(uses ? "AI の推測と時刻の分からない予定は、先に確認します。" : "1件ずつ確認してから使います。")
        }
        .listRowBackground(Theme.surface2)
        if !store.intake.inUse.isEmpty {
            Section {
                ForEach(store.intake.inUse) { item in
                    Label {
                        Text(verbatim: item.statement)
                    } icon: {
                        Image(systemName: item.kind.symbol).foregroundStyle(Theme.lavender)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityHint(item.kind.label)
                    .swipeActions {
                        Button("使わない", role: .destructive) { Task { await store.reply(to: item, accept: false) } }
                            .dimmedWhenDisabled(store.intake.replying != nil)
                    }
                }
                if let id = store.intake.failedReply, store.intake.inUse.contains(where: { $0.id == id }) {
                    Text("外せませんでした。もう一度試してください").font(.footnote).foregroundStyle(Theme.text2)
                }
            } header: {
                Text("使っていること")
            } footer: {
                Text("左にスワイプすると外せます。")
            }
            .listRowBackground(Theme.surface2)
        }
    }

    private func save(_ enabled: Bool) {
        saving = true
        Task {
            do {
                try await store.update(ProfilePatch(usesAgentInput: enabled))
                failed = false
            } catch {
                failed = true
            }
            saving = false
        }
    }
}
