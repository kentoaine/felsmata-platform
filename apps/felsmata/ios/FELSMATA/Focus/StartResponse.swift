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
}

extension Store {
    func respondToReminder(_ intent: FocusReminders.Intent) async {
        guard !schedulingStopped, !needsOnboarding else { return }
        switch intent {
        case .start(let start):
            startFocus(from: start)
        case .decline(let start):
            guard let target = focusTarget(from: start), focus != target else { return }
            let now = sources.now()
            replies.decline(target.nodeID, now: now)
            if database.owner != nil { FocusReminders.withdraw(target.taskID, actions: [target.nodeID]) }
            tab = .home
            let shared = sharesCallPlan
            if shared { await reportDecline(target.nodeID) }
            await refreshPlan()
            if shared { askAboutStart(target) }
        }
    }

    func reportDecline(_ actionID: UUID) async {
        for attempt in 1...2 {
            guard sharesCallPlan, !Task.isCancelled else { return }
            do {
                _ = try await notStarted(actionID, reason: nil)
                return
            } catch APIClient.Failure.offline where attempt == 1 {
                continue
            } catch {
                if !schedulingStopped { replies.note = "見送りを送れませんでした。電話が届くことがあります。" }
                return
            }
        }
    }

    private func notStarted(_ actionID: UUID, reason: NotStarted.Reason?) async throws -> NotStarted.Response {
        try await api.send("POST", "/v1/calls/not-started", NotStarted(actionId: actionID, reason: reason), timeout: 5)
    }

    private func canAskAboutStart(_ target: FocusTarget) -> Bool {
        sharesCallPlan && focus == nil && task(target.taskID)?.pendingAction(target.nodeID) != nil
            && !mutedTasks(at: sources.now()).contains(target.taskID)
    }

    func askAboutStart(_ target: FocusTarget) {
        guard canAskAboutStart(target) else { return }
        replies.askAboutStart(target, at: sources.now())
        if replies.startPrompt?.target == target { tab = .home }
    }

    var startPrompt: StartPrompt? {
        guard let prompt = replies.startPrompt, replies.today.day == Timestamp.planDay(sources.now()),
              canAskAboutStart(prompt.target) else { return nil }
        return prompt
    }

    func answerStartPrompt(_ prompt: StartPrompt, reason: NotStarted.Reason) async {
        guard startPrompt == prompt, prompt.step == .ask else { return }
        let sending = StartPrompt(target: prompt.target, step: .sending)
        replies.startPrompt = sending
        do {
            let response = try await notStarted(prompt.target.nodeID, reason: reason)
            guard startPrompt == sending else { return }
            switch response.next {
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
