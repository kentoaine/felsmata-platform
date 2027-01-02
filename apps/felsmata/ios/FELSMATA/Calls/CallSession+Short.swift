import Foundation

struct ShortCallContent: Equatable {
    let title: String
    var detail: String?
    var target: FocusTarget?
}

extension Store {
    func shortCallContent(_ subject: ShortCall, invitation: CallInvitation?) -> ShortCallContent {
        let now = sources.now()
        switch subject {
        case .unknown:
            return ShortCallContent(title: "少しだけ話しましょう")
        case .beforeEvent:
            guard sources.calendarAvailable(),
                  let event = events.filter({ $0.start > now && $0.end > $0.start && $0.noTaskOnly != true })
                    .min(by: { $0.start < $1.start }) else {
                return ShortCallContent(title: "予定を確認しましょう")
            }
            let clock = ClockTime.text(minutes: ClockTime.minutes(event.start, calendar: Timestamp.planCalendar))
            let title = TaskCopy.publicAction(event.title, fallback: "予定")
            let piece = nowCard.piece
            let step = piece.flatMap { piece -> TaskNode? in
                let end = Date(timeIntervalSince1970: piece.end / 1000)
                guard end <= event.start, end > now else { return nil }
                return task(piece.taskId)?.pendingAction(piece.actionId)
            }
            let detail = step.map { "それまでに、" + TaskCopy.publicAction($0.title, fallback: "次の一歩を確認") }
            return ShortCallContent(title: "\(clock)　\(title)", detail: detail ?? "それまでは準備の時間に。")
        case .action:
            let piece: DayDecision.Piece?
            if let action = invitation?.actionID {
                piece = startCallPlan(at: now)?.decision?.blocks.first {
                    $0.actionId == action && $0.end > now.timeIntervalSince1970 * 1000
                }
            } else {
                piece = nowCard.piece
            }
            guard let piece, let action = task(piece.taskId)?.pendingAction(piece.actionId),
                  maySuggest(.init(taskID: piece.taskId, nodeID: action.id), at: now) else {
                return ShortCallContent(title: "今の計画を確認しましょう")
            }
            return ShortCallContent(title: TaskCopy.publicAction(action.title, fallback: "次の行動"), target: piece.target)
        case .atRisk:
            let risk: DayDecision.Outlook?
            if let id = invitation?.taskID { risk = shortage(for: id) } else { risk = shortage }
            guard let risk, let task = task(risk.taskId) else {
                return ShortCallContent(title: "締切の見通しを確認しましょう")
            }
            let title = TaskCopy.publicAction(task.title, fallback: "次の締切")
            guard let step = nextStep(for: task), maySuggest(.init(taskID: task.id, nodeID: step.id), at: now) else {
                return ShortCallContent(title: title)
            }
            return ShortCallContent(title: title, detail: TaskCopy.publicAction(step.title, fallback: "次の行動"),
                                    target: .init(taskID: task.id, nodeID: step.id))
        }
    }
}

extension CallSession {
    /// つながるまで 60 秒、つながってから 90 秒。引っかかりを聞いて、小さい一歩を決めるところまで話せる長さにする。
    static func shortDeadline(started: ContinuousClock.Instant, connected: ContinuousClock.Instant?) -> ContinuousClock.Instant {
        connected.map { $0 + .seconds(90) } ?? started + .seconds(60)
    }

    func scheduleShortEnd(started: ContinuousClock.Instant, connected: ContinuousClock.Instant? = nil) {
        shortTimeout?.cancel()
        shortTimeout = nil
        guard shortCall != nil, invitation?.rang == true else { return }
        let deadline = Self.shortDeadline(started: started, connected: connected)
        shortTimeout = Task { [weak self] in
            guard await CallKitService.deadlineElapsed(until: deadline), let self else { return }
            self.shortTimeout = nil
            await self.hangUp()
        }
    }

    var shortContent: ShortCallContent? {
        shortCall.map { store.shortCallContent($0, invitation: invitation) }
    }

    func beginFromCall(_ target: FocusTarget) {
        guard store.activeCall === self, phase == .talking, store.focus == nil, shortContent?.target == target else { return }
        store.startFocus(on: target.taskID, nodeID: target.nodeID)
        guard store.focus == target else { return }
        store.tab = .home
        store.activeCall = nil
        Task { await hangUp() }
    }

    func returnFromShortCall() {
        guard store.activeCall == nil, store.focusTracker.lastStart == lastFocusAtAnswer,
              lines.contains(where: { !$0.fromAI && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
              !noted.contains(where: { $0.startAt != nil || $0.candidateId != nil }),
              !items.contains(where: { $0.plannedStart != nil || $0.candidateID != nil }),
              let target = shortContent?.target else { return }
        store.askAboutStart(target)
    }
}
