import SwiftUI

/// 続いている対話に戻る入口。
struct IntroductionNotice: View {
    @Environment(Store.self) private var store
    let open: () -> Void

    var body: some View {
        let count = store.introduction.unanswered
        let answered = count > 0 || !store.introduction.candidates.isEmpty
        Button(action: open) {
            HStack(spacing: 12) {
                if let talk = store.introduction.introduction {
                    AgentAvatar(kind: talk.client)
                    Text(verbatim: talk.sourceLabel + (answered ? " から" : " と話す")).font(.headline)
                }
                Spacer(minLength: 0)
                if count > 0 { Text("\(count)").font(.title2.bold()).monospacedDigit() }
                Image(systemName: "chevron.right").foregroundStyle(Theme.text2).accessibilityHidden(true)
            }
            .padding(16)
            .card()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("会話の画面を開きます")
        .accessibilityIdentifier("introduction-return")
    }
}
