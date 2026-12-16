import SwiftUI

struct MemorySettings: View {
    @Environment(Store.self) private var store
    @State private var memories: [MemoryDTO] = []
    @State private var failure: String?

    var body: some View {
        SettingsPage(title: "会話のメモリ") {
            Section {
                if memories.isEmpty { Text("まだありません").foregroundStyle(Theme.text3) }
                ForEach(memories) { memory in
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            if let label = memory.contextLabel {
                                Text(label).font(.caption.weight(.semibold)).foregroundStyle(Theme.text2)
                            }
                            Text(memory.body).font(.subheadline)
                        }
                    } icon: {
                        Image(systemName: memory.kind == "long" ? "lock" : "clock")
                    }
                    .labelStyle(MemoryLabelStyle())
                    .accessibilityElement(children: .combine)
                }
                .onDelete { offsets in
                    let removed = offsets.map { memories[$0] }
                    memories.remove(atOffsets: offsets)
                    Task { await forget(removed) }
                }
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    Text("通話のあとに反映したことです。次の通話とタスクの分け方に使います。左にスワイプで消せます。")
                    if let failure {
                        Text(verbatim: failure).font(.caption.monospaced())
                    }
                }
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
    }

    private func reload() async {
        do {
            memories = try await store.memories()
            failure = nil
        } catch {
            failure = APIClient.Failure.note(for: error)
        }
    }

    private func forget(_ removed: [MemoryDTO]) async {
        do {
            for memory in removed { try await store.forget(memory) }
            failure = nil
        } catch {
            await reload()
            failure = APIClient.Failure.note(for: error)
        }
    }
}

/// 長く覚えること（鍵）と、期限つきの最近のこと（時計）を、記号で見分ける。
private struct MemoryLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            configuration.icon
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.lavender)
            configuration.title
        }
    }
}
