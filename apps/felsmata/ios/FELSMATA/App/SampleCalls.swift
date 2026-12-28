#if DEBUG
import SwiftUI
import UserNotifications

enum SampleCalls: Equatable {
    case reminder, prompts, duringFocus, short(ShortCall), evening, recovered, decisions

    init?(_ name: String) {
        switch name {
        case "reminder": self = .reminder
        case "prompts": self = .prompts
        case "duringFocus": self = .duringFocus
        case "evening": self = .evening
        case "recovered": self = .recovered
        case "decisions": self = .decisions
        default:
            guard let subject = ShortCall(rawValue: name) else { return nil }
            self = .short(subject)
        }
    }

    @MainActor
    func present(in store: Store) {
        switch self {
        case .prompts: break
        case .duringFocus:
            guard let first = store.nowCard.piece,
                  let other = store.plan?.decision?.blocks.first(where: { $0.actionId != first.actionId }) else { return }
            store.startNow(first)
            store.startFocus(from: .init(taskID: other.taskId, nodeID: other.actionId))
        case .reminder:
            let now = store.sources.now()
            let next = store.nowCard.piece
            store.sampleReminder = FocusReminders.reminders(plan: store.plan, tasks: store.taskRows, now: now)
                .first { $0.start.nodeID == next?.actionId }
        case .short(let subject):
            var payload = ["kind": subject.kind.rawValue, "shortCallKind": subject.rawValue]
            if subject == .beforeEvent { payload["kind"] = "before_event" }
            if subject == .action { payload["actionId"] = store.nowCard.piece?.actionId.uuidString }
            if subject == .atRisk { payload["taskId"] = store.shortage?.taskId.uuidString }
            let session = CallSession(sampleLines: [], notes: [], store: store, talking: true, invitation: CallInvitation(payload))
            store.activeCall = session
            session.scheduleShortEnd(started: .now, connected: .now)
        case .recovered:
            guard let review = store.pendingReviews.first, let offer = review.items.first else { return }
            let original = NotedItem(group: "plan", title: offer.title, candidateId: UUID())
            store.checkAgreements(callID: review.call.id, at: store.sources.now(), notes: [original],
                                  reviewed: store.reviewItems(review.items, for: review.call))
            store.showsConfirmations = true
        case .decisions:
            guard let review = store.pendingReviews.first else { return }
            store.activeCall = CallSession(reviewing: review, store: store)
        case .evening:
            guard let review = store.pendingReviews.first(where: { $0.call.kind == "evening" }) else { return }
            let summary = "今日は発表資料と実験レポートを進める予定でした。発表の目的は書けたので、残りは見出しと本文、レポートです。明日は9:30から見出し、そのあとに本文とレポートの順で進めます。"
            let session = CallSession(reviewing: review, store: store)
            session.prepareCall(.init(callId: review.call.id, conversationToken: "sample", variables: ["verified_plan_summary": summary]))
            store.activeCall = session
        }
    }

    static func eveningReview(for task: TaskDTO, now: Date, recovered: Bool = false) -> PendingReview {
        let call = CallDTO(id: UUID(), kind: "evening", startedAt: now.addingTimeInterval(-120), endedAt: now, summary: "")
        let tomorrow = Timestamp.planCalendar.startOfDay(for: now).addingTimeInterval(86_400 + 9.5 * 3600)
        let detail = CallItemDetail(candidateId: recovered ? nil : UUID(), startAt: Timestamp.format(tomorrow),
                                    taskId: task.id, needsConfirmation: recovered ? true : nil)
        let item = CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: task.title, detail: detail)
        return PendingReview(call: call, items: [item])
    }

    /// 決めた開始、迷った開始、候補の採否、手順、締切なしが 1 つずつ並ぶ確認。
    static func decisionReview(for tasks: [TaskDTO], now: Date) -> PendingReview? {
        let open = tasks.filter { $0.status == "open" }
        let candidates = tasks.filter { $0.status == "inbox" }
        guard open.count > 1, candidates.count > 1 else { return nil }
        let call = CallDTO(id: UUID(), kind: "intake", startedAt: now.addingTimeInterval(-120), endedAt: now, summary: "")
        func item(_ task: TaskDTO, _ detail: CallItemDetail) -> CallItemDTO {
            var detail = detail
            detail.taskId = task.id
            detail.taskTitle = task.title
            return CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: task.title, detail: detail)
        }
        let start = Timestamp.format(now.addingTimeInterval(4 * 3600))
        return PendingReview(call: call, items: [
            item(open[0], CallItemDetail(startAt: start)),
            item(open[1], CallItemDetail(startAt: start, needsConfirmation: true)),
            item(candidates[0], CallItemDetail(intake: .adopt, outline: .init(steps: ["見出しを3つ書く", "表を写す"]), project: "夏の実習")),
            item(candidates[1], CallItemDetail(intake: .drop)),
            item(open[0], CallItemDetail(outline: .init(done: "先生に通しで見せられる", steps: ["図を集める", "順番を決める"]))),
            item(open[1], CallItemDetail(noDeadline: true)),
        ])
    }

    static func next(for body: Data) throws -> String {
        struct Input: Decodable { let actionId: UUID; var reason: NotStarted.Reason? }
        let reason = try APIClient.decoder.decode(Input.self, from: body).reason
        return (reason?.next ?? .keep).rawValue
    }
}

struct SampleStartNotice: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let reminder: FocusReminders.Reminder

    var body: some View {
        let request = FocusReminders.request(for: reminder, now: store.sources.now())
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("開始の通知の見本", systemImage: "bell.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                Spacer()
                Button { store.sampleReminder = nil } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44)
                }
                .accessibilityLabel("閉じる")
            }
            Text(request.content.title).font(.headline)
            Text(request.content.body).font(.subheadline)
            let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
            layout {
                Button("今はしない") { respond(request, action: FocusReminders.declineAction) }
                    .frame(maxWidth: .infinity, minHeight: 44)
                Button("電話で相談") { respond(request, action: FocusReminders.callAction) }
                    .frame(maxWidth: .infinity, minHeight: 44)
                PrimaryButton("始める", symbol: "play.fill") { respond(request, action: FocusReminders.startAction) }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 16)
        .card()
        .accessibilityIdentifier("sample-start-notification")
    }

    private func respond(_ request: UNNotificationRequest, action: String) {
        guard let intent = FocusReminders.intent(for: request, action: action, owner: nil) else { return }
        store.sampleReminder = nil
        Task { await store.respondToReminder(intent) }
    }
}
#endif
