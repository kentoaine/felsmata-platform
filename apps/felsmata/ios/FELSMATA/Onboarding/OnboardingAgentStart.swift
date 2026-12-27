import SwiftUI

extension Store {
    enum PasteChoice: Equatable {
        case task(InboxItem)
        case context(ContextItem)
    }

    var firstPasteChoice: PasteChoice? {
        for id in intake.firstReview ?? [] {
            if let task = inbox.first(where: { $0.id == id }) { return .task(task) }
            if let item = intake.pending.first(where: { $0.id == id && !$0.needsTime }) { return .context(item) }
        }
        return nil
    }
}

struct OnboardingAgentStart: View {
    @Environment(Store.self) private var store
    @State private var showsConnection = false
    @State private var failedTask: UUID?
    @Binding var answering: Bool
    /// 今日の画面へ進む。続けて用件の候補を通話で確かめるときは真で呼ぶ。
    let finish: (_ calling: Bool) -> Void

    var body: some View {
        @Bindable var intake = store.intake
        VStack(spacing: 12) {
            if intake.firstReview != nil {
                if let choice = store.firstPasteChoice {
                    switch choice {
                    case .task(let item): taskChoice(item)
                    case .context(let item): ContextCard(item: item)
                    }
                    Button("残りはあとで確認") { finish(false) }.frame(minHeight: 44)
                } else {
                    PrimaryButton("今日の計画を見る", symbol: "arrow.right") { finish(false) }
                        .accessibilityIdentifier("onboarding-finish-without-call")
                }
            } else {
                PrimaryButton("AIと始める", symbol: "bubble.left.and.bubble.right") { showsConnection = true }
                    .accessibilityIdentifier("onboarding-agent-connect")
                Button { intake.presented = .paste } label: {
                    ReplyLabel("AIの返事を貼る", symbol: "doc.on.clipboard")
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("onboarding-agent-paste")
                Button("今はつながず、今日へ") { finish(false) }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("onboarding-later")
            }
        }
        .privacySensitive()
        .sheet(item: $intake.presented) { IntakeSheet(source: $0) }
        .task {
            await store.introduction.refresh()
            if store.introduction.reopens() { showsConnection = true }
        }
        .sheet(isPresented: $showsConnection) { IntroductionSheet(onFinish: finish) }
    }

    private func taskChoice(_ item: InboxItem) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("タスク", systemImage: "checkmark.circle").font(.caption).foregroundStyle(Theme.text2)
            Text(verbatim: item.title).font(.headline)
            if let evidence = item.origin?.excerpt {
                Text(verbatim: evidence).font(.footnote).foregroundStyle(Theme.text2)
            }
            if failedTask == item.id {
                Text("返事を送れませんでした。もう一度お試しください。").font(.footnote).foregroundStyle(Theme.text2)
            }
            ConfirmationActions(decline: "ちがう", accept: "追加する") {
                answer(item, accept: false)
            } onAccept: {
                answer(item, accept: true)
            }
        }
        .padding(16)
        .card()
    }

    private func answer(_ item: InboxItem, accept: Bool) {
        guard !answering else { return }
        answering = true
        Task {
            defer { answering = false }
            do {
                try await store.reply(to: item, accept: accept)
                failedTask = nil
            } catch {
                failedTask = item.id
            }
        }
    }
}
