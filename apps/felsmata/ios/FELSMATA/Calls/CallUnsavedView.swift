import SwiftUI

/// 通話のまとめに失敗したとき。拾ったものと理由を見せ、同じ内容でやり直せる。
struct CallUnsavedView: View {
    @Environment(Store.self) private var store
    let session: CallSession
    let reason: String
    @State private var confirmsDiscard = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(CallRemember.enabled ? "今回覚えること・未送信" : "まだ反映できていない")
                    .font(.system(size: 24, weight: .bold))
                Spacer()
                Button { confirmsDiscard = true } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("この通話の記録を破棄")
            }
            .padding(.top, 28)
            if CallRemember.enabled {
                Text(session.hasSavedRecord ? "端末に保存済み・タスクには未反映" : "端末での保存を確認できません")
                    .font(.subheadline)
            }
            Text(verbatim: reason)
                .font(.caption.monospaced())
                .foregroundStyle(Theme.text2)
                .padding(.bottom, 16)
                .accessibilityLabel("理由 \(reason)")

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(session.noted.enumerated()), id: \.offset) { index, item in
                        if index > 0 { Divider().overlay(Theme.line) }
                        let group = ReviewGroup(wire: item.group) ?? .task
                        Label {
                            Text(item.title).font(.system(size: 15, weight: .semibold))
                        } icon: {
                            Image(systemName: group.symbol).foregroundStyle(group.color)
                        }
                        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                    }
                }
                .padding(.horizontal, 16)
                .card()
                .opacity(session.noted.isEmpty ? 0 : 1)
            }
            .scrollIndicators(.hidden)

            Button {
                Task { await session.finish() }
            } label: {
                Label("もう一度", systemImage: "arrow.clockwise")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            }
            .accessibilityLabel("通話のまとめをやり直す")
            Button("あとで") { store.closeCall(session) }
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .confirmationDialog("この通話の記録を破棄する？", isPresented: $confirmsDiscard, titleVisibility: .visible) {
            Button("破棄", role: .destructive) {
                Task {
                    await session.discard()
                    store.closeCall(session)
                }
            }
        }
    }
}
