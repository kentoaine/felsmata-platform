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
        enum Next: String, Decodable {
            case split, rephrase, redistribute, keep
            case suggestPlace = "suggest_place"
        }
        let next: Next
    }

    let actionId: UUID
    var reason: Reason?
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
            if sharesCallPlan { await reportDecline(target.nodeID) }
            await refreshPlan()
        }
    }

    func reportDecline(_ actionID: UUID) async {
        do {
            let _: NotStarted.Response = try await api.send("POST", "/v1/calls/not-started", NotStarted(actionId: actionID), timeout: 5)
        } catch {
            if !schedulingStopped { replies.note = "見送りを送れませんでした。電話が届くことがあります。" }
        }
    }
}
