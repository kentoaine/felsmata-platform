import SwiftUI

struct MemorySettings: View {
    @Environment(Store.self) private var store
    @State private var records: [MemoryRecord] = []

    var body: some View {
        SettingsPage(title: "会話のメモリ") {
            Section {
                if records.isEmpty { Text("まだありません").foregroundStyle(Theme.text3) }
                ForEach(records, id: \.id) { record in
                    Text(record.body).font(.system(size: 15))
                }
                .onDelete { offsets in
                    for index in offsets {
                        if let id = records[index].id { try? store.memory.forget(id) }
                    }
                    records.remove(atOffsets: offsets)
                }
            } footer: {
                Text("通話で話したことを、このiPhoneの中に置いています。次の通話で、関係のあるものだけをキャラクターに渡します。左にスワイプで消せます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear { records = (try? store.memory.all()) ?? [] }
    }
}
