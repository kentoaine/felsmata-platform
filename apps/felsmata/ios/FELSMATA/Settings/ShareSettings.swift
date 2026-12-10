import SwiftUI

/// チームに見せている目安の状態。範囲を選ぶのはここではなく、すべて非公開にするだけを行う。
struct ShareSettings: View {
    @Environment(Store.self) private var store
    @State private var rows: [Row] = []
    @State private var loaded = false
    @State private var failed = false
    @State private var confirmsHide = false

    struct Row: Identifiable, Equatable {
        let id: UUID
        let name: String
        let share: MyShareDTO
    }

    var body: some View {
        SettingsPage(title: "チームへの共有") {
            Section {
                if rows.isEmpty {
                    Text(loaded ? "チームには何も見せていません" : "読み込んでいます").foregroundStyle(Theme.text3)
                }
                ForEach(rows) { row in
                    HStack {
                        Text(row.name).font(.system(size: 16, weight: .semibold)).lineLimit(1)
                        Spacer(minLength: 8)
                        Text(Self.state(row.share)).font(.subheadline).foregroundStyle(Theme.text3)
                    }
                    .frame(minHeight: 44)
                    .accessibilityElement(children: .combine)
                }
                if failed { Text("読み込めませんでした").foregroundStyle(Theme.text3) }
            } footer: {
                Text("見せられるのは目安の段階だけです。点数や心拍などの数値、睡眠の時刻は見せません。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                Button("すべて非公開にする", role: .destructive) { confirmsHide = true }
                    .disabled(!rows.contains { $0.share.isShared })
            } footer: {
                Text("すべてのチームで、目安を見せるのをやめます。見せ直す操作は、WEB の設定からできます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
        .confirmationDialog("すべてのチームで目安を非公開にしますか？", isPresented: $confirmsHide, titleVisibility: .visible) {
            Button("非公開にする", role: .destructive) {
                Task {
                    do {
                        try await store.hideAllShares()
                        failed = false
                    } catch {
                        failed = true
                    }
                    await reload()
                }
            }
            Button("キャンセル", role: .cancel) {}
        }
    }

    static func state(_ share: MyShareDTO) -> String {
        guard share.isShared else { return "非公開" }
        if !share.consentCurrent { return "同意の更新が必要" }
        return share.scope == "axes" ? "総合と軸の段階" : "総合の段階"
    }

    private func reload() async {
        do {
            let status = try await store.shareStatus()
            let names = Dictionary(status.groups.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
            rows = status.shares.compactMap { share in
                names[share.groupId].map { Row(id: share.groupId, name: $0, share: share) }
            }
            failed = false
        } catch {
            failed = true
        }
        loaded = true
    }
}
