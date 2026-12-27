import Foundation

struct NotStarted: Encodable, Equatable {
    enum Reason: String, Codable, CaseIterable {
        case tooBig = "too_big"
        case wrongPlace = "wrong_place"
        case unclear
        case lowCapacity = "low_capacity"
        case interrupted

        var label: String {
            switch self {
            case .tooBig: "大きすぎた"
            case .wrongPlace: "場所が合わない"
            case .unclear: "何をするか曖昧"
            case .lowCapacity: "余力が無い"
            case .interrupted: "割り込み"
            }
        }

        var next: Response.Next {
            switch self {
            case .tooBig: .split
            case .wrongPlace: .suggestPlace
            case .unclear: .rephrase
            case .lowCapacity: .redistribute
            case .interrupted: .keep
            }
        }
    }

    struct Response: Decodable {
        enum Next: String {
            case split, rephrase, redistribute, keep
            case suggestPlace = "suggest_place"
        }
        private enum CodingKeys: String, CodingKey { case next }
        let next: Next

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            let value = try fields.decodeIfPresent(String.self, forKey: .next)
            next = value.flatMap(Next.init(rawValue:)) ?? .keep
        }
    }

    let actionId: UUID
    var reason: Reason?
}

struct StartPrompt: Equatable {
    enum Step: Equatable {
        case ask, sending, revise, rename, place, redistribute, failed
    }

    let target: FocusTarget
    var step = Step.ask
    var afterDecline = false
}

extension Store {
    func respondToReminder(_ intent: FocusReminders.Intent) async {
        guard !schedulingStopped, !needsOnboarding else { return }
        switch intent {
        case .start(let start):
            startFocus(from: start)
        case .call(let start):
            let target = focusTarget(from: start)
            startCall(.nudge, about: CallInvitation(startingAction: target?.nodeID, of: target?.taskID))
        case .decline(let start):
            guard let target = focusTarget(from: start), focus != target else { return }
            tab = .home
            await declineNow(target, minutes: focusLength(of: target, offered: start.minutes).minutes)
        }
    }

    /// 電話が切でも、合意した開始の時刻にはサーバーが声をかける。見送ったことを伝えて止める。
    func reportDecline(_ target: FocusTarget, at now: Date) async {
        let agreed = task(target.taskID)?.plannedAt.map { Timestamp.planDay($0) == Timestamp.planDay(now) } == true
        for attempt in 1...2 {
            guard sharesCallPlan || agreed, !schedulingStopped, !Task.isCancelled else { return }
            do {
                _ = try await notStarted(target.nodeID, reason: nil)
                return
            } catch APIClient.Failure.offline where attempt == 1 {
                continue
            } catch APIClient.Failure.server(404, _) where !sharesCallPlan {
                return
            } catch {
                if !schedulingStopped {
                    replies.note = "見送りを送れませんでした。\(sharesCallPlan ? "電話" : "通知")が届くことがあります。"
                }
                return
            }
        }
    }

    private func notStarted(_ actionID: UUID, reason: NotStarted.Reason?) async throws -> NotStarted.Response {
        try await api.send("POST", "/v1/calls/not-started", NotStarted(actionId: actionID, reason: reason), timeout: 5)
    }

    private func canAskAboutStart(_ target: FocusTarget, afterDecline: Bool) -> Bool {
        !schedulingStopped && (afterDecline || sharesCallPlan) && focus == nil && task(target.taskID)?.pendingAction(target.nodeID) != nil
            && !mutedTasks(at: sources.now()).contains(target.taskID)
    }

    func askAboutStart(_ target: FocusTarget, afterDecline: Bool = false) {
        guard canAskAboutStart(target, afterDecline: afterDecline) else { return }
        replies.askAboutStart(target, at: sources.now(), afterDecline: afterDecline)
        if replies.startPrompt?.target == target { tab = .home }
    }

    var startPrompt: StartPrompt? {
        guard let prompt = replies.startPrompt, replies.today.day == Timestamp.planDay(sources.now()),
              canAskAboutStart(prompt.target, afterDecline: prompt.afterDecline) else { return nil }
        return prompt
    }

    func dismissStartPrompt(_ prompt: StartPrompt) {
        guard replies.startPrompt?.target == prompt.target else { return }
        replies.startPrompt = nil
        if replies.awaitingReason?.actionId == prompt.target.nodeID { releaseReaction() }
    }

    func answerStartPrompt(_ prompt: StartPrompt, reason: NotStarted.Reason) async {
        guard startPrompt == prompt, prompt.step == .ask else { return }
        var sending = prompt
        sending.step = .sending
        replies.startPrompt = sending
        if replies.awaitingReason?.actionId == prompt.target.nodeID {
            releaseReaction(Reaction.Reason(rawValue: reason.rawValue))
        }
        do {
            let next = sharesCallPlan ? try await notStarted(prompt.target.nodeID, reason: reason).next : reason.next
            guard startPrompt == sending else { return }
            switch next {
            case .split: replies.startPrompt?.step = .revise
            case .rephrase: replies.startPrompt?.step = .rename
            case .suggestPlace: replies.startPrompt?.step = .place
            case .redistribute:
                let updated = await refreshPlan()
                if startPrompt == sending { replies.startPrompt?.step = updated ? .redistribute : .failed }
            case .keep: replies.startPrompt = nil
            }
        } catch {
            if startPrompt == sending { replies.startPrompt?.step = .failed }
        }
    }
}
