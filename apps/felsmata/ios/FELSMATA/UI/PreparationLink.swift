import SwiftUI

struct PreparationLink: View {
    let node: TaskNode
    var general: Preparation?
    @State private var showing = false

    var body: some View {
        if node.awaitingPreparation {
            Label("この一歩の下準備はまだ届いていません", systemImage: "clock")
                .font(.footnote)
                .foregroundStyle(Theme.text2)
                .accessibilityHint("届くまでは自分で進める分を計画に残します")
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
