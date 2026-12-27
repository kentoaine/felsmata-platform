import SwiftUI

struct PreparationLink: View {
    let node: TaskNode
    var general: Preparation?
    @State private var showing = false

    var body: some View {
        if let status = node.preparationStatus {
            Label(status, systemImage: node.prepStatus == "returned" ? "checkmark.circle" : "clock")
                .font(.footnote)
                .foregroundStyle(Theme.text2)
        } else if node.awaitingPreparation && node.prepStatus == nil {
            Label("下準備を依頼済み・資料は未着", systemImage: "clock")
                .font(.footnote)
                .foregroundStyle(Theme.text2)
                .accessibilityLabel("この一歩の下準備を依頼済みです。資料はまだ届いていません")
                .accessibilityHint("資料が届くまで予定は減りません")
        }
        if let preparation = node.preparation ?? general {
            Button { showing = true } label: {
                Label(node.preparation == nil ? "タスク全体の資料を見る" : "下準備を見る", systemImage: "doc.text")
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.action)
            .accessibilityHint(node.title)
            .sheet(isPresented: $showing) {
                PreparationSheet(preparation: preparation)
            }
        }
    }
}
