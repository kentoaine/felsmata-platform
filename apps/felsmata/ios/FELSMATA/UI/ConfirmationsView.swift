import SwiftUI

struct ConfirmationsView: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var taskFailures = 0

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
                    ForEach(queue.calls, id: \.call.id) { pending in
                        PendingCallConfirmation(pending: pending) { taskFailures += $0 }
                    }
                    ForEach(queue.introductions) { candidate in
                        IntroductionConfirmation(candidate: candidate, store: store)
                            .id(candidate.item.topic)
                    }
                    ForEach(queue.context) { item in ContextCard(item: item) }
                    ForEach(queue.taskPrompts) { prompt in TaskQuestionConfirmation(prompt: prompt) }
                    if !queue.inbox.isEmpty {
                        heading("タスク候補", symbol: "tray")
                        VStack(spacing: 0) {
                            ForEach(queue.inbox) { item in
                                if item.id != queue.inbox.first?.id { Divider().overlay(Theme.line) }
                                InboxRow(item: item)
                            }
                        }
                        .padding(.leading, 16)
                        .padding(.trailing, 8)
                        .card()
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
        .navigationTitle("確認")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar(.hidden, for: .tabBar)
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

private struct IntroductionConfirmation: View {
    let candidate: AgentIntroductionSession.Candidate
    @State private var session: AgentIntroductionSession

    init(candidate: AgentIntroductionSession.Candidate, store: Store) {
        self.candidate = candidate
        _session = State(initialValue: AgentIntroductionSession(store: store, candidate: candidate))
    }

    var body: some View {
        let item = candidate.item
        let name = candidate.connection.clientName
        VStack(alignment: .leading, spacing: 10) {
            Label(item.basis == .inferred ? "\(name) の推測" : "\(name) で話したこと",
                  systemImage: item.basis == .inferred ? "square.dashed" : "quote.opening")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text2)
            Text(verbatim: item.text).font(.headline)
            if let due = item.dueOn {
                Label("締切 \(due)", systemImage: "calendar").font(.subheadline).monospacedDigit()
            }
            if candidate.exchange.speechEnabled {
                IntroListenButton(introductionID: candidate.id, topic: item.topic)
            }
            if item.kind == .memory {
                Text("次の通話や作業の進め方に使うために、覚えておいていい？")
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
            }
            if case .problem = session.screen {
                Button("返事を確認し直す", systemImage: "arrow.clockwise") { Task { await session.check() } }
                    .frame(minHeight: 44)
            } else {
                ConfirmationActions(decline: "違います", accept: item.kind == .task ? "タスクに追加" : "覚える") {
                    Task { await session.answer(item, accept: false) }
                } onAccept: {
                    Task { await session.answer(item, accept: true) }
                }
            }
        }
        .dimmedWhenDisabled(session.busy)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}
