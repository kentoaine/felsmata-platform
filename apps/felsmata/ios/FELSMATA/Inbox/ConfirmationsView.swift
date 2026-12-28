import SwiftUI

private extension UnconfirmedAgreements {
    var noticeID: String { "agreement-\(id)" }
}

struct ConfirmationsView: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var taskFailures = 0
    @State private var showsTalk = false
    @State private var callHeld = false

    var body: some View {
        TimelineView(.everyMinute) { _ in
            let queue = store.confirmations
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if taskFailures > 0 {
                        Text(TaskCopy.failedTasks(taskFailures))
                            .font(.subheadline)
                            .foregroundStyle(Theme.text2)
                    }
                    if queue.count == 0 {
                        ContentUnavailableView("確認はありません", systemImage: "checkmark.circle")
                    }
                    if let question = queue.question { QuestionCard(question: question) }
                    if let place = queue.place { PlaceSuggestionCard(prompt: place) }
                    ForEach(queue.agreements, id: \.noticeID) { notice in UnconfirmedAgreementNotice(notice: notice) }
                    ForEach(queue.briefs) { prompt in BriefConfirmation(prompt: prompt) }
                    ForEach(queue.calls, id: \.call.id) { pending in
                        PendingCallConfirmation(pending: pending) { taskFailures += $0 }
                    }
                    if queue.introduced > 0 { IntroductionNotice { showsTalk = true } }
                    ForEach(queue.context) { item in ContextCard(item: item) }
                    ForEach(queue.taskPrompts) { prompt in TaskQuestionConfirmation(prompt: prompt) }
                    if !queue.inbox.isEmpty {
                        heading("タスク候補", symbol: "tray")
                        ProjectList(queue.inbox, project: \.project) { InboxRow(item: $0) }
                        IntakeCallButton(talk: store.introduction, count: queue.inbox.count, finish: call)
                            .dimmedWhenDisabled(store.activeCall != nil)
                            .accessibilityIdentifier("confirmations-call")
                        if callHeld, let trouble = store.introduction.trouble {
                            TalkTrouble(trouble: trouble).frame(maxWidth: .infinity)
                        }
                    }
                    if !queue.recordings.isEmpty {
                        heading("Watch の録音", symbol: "applewatch")
                        ForEach(queue.recordings) { notice in WatchCaptureReview(notice: notice) }
                    }
                    if !queue.team.isEmpty {
                        heading("チームから", symbol: "person.2")
                        ForEach(queue.team) { offer in TeamOfferConfirmation(offer: offer) }
                    }
                    if !queue.unsent.isEmpty {
                        heading("未送信の通話", symbol: "phone.arrow.up.right")
                        ForEach(queue.unsent, id: \.callId) { record in UnsentCallConfirmation(record: record) }
                    }
                }
                .padding(20)
                .privacySensitive()
                .redacted(reason: scenePhase == .active ? [] : .privacy)
            }
            .scrollIndicators(.hidden)
        }
        .screenBackground()
        .sheet(isPresented: $showsTalk) { IntroductionSheet() }
        .navigationTitle("確認")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar(.hidden, for: .tabBar)
    }

    private func call(ready: Bool) {
        callHeld = !ready
        guard ready else { return }
        let talk = store.introduction
        if talk.settled { Task { await talk.close() } }
        store.startCall(.intake)
    }

    private func heading(_ title: String, symbol: String) -> some View {
        Label(title, systemImage: symbol)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.text2)
            .padding(.top, 8)
            .accessibilityAddTraits(.isHeader)
    }
}

struct ConfirmationActions: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let decline: String
    let accept: String
    var canDecline = true
    var canAccept = true
    var symbol = "checkmark"
    let onDecline: () -> Void
    let onAccept: () -> Void

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            Button(action: onDecline) { ReplyLabel(decline, symbol: "xmark") }
                .dimmedWhenDisabled(!canDecline)
            Button(action: onAccept) {
                Label(accept, systemImage: symbol)
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .multilineTextAlignment(.center)
                    .foregroundStyle(Theme.action)
                    .padding(.horizontal, 8)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            }
            .dimmedWhenDisabled(!canAccept)
        }
        .buttonStyle(.plain)
    }
}
