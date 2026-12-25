import Foundation

struct ConfirmationQueue {
    let question: DayDecision.Question?
    let place: PlaceSuggestion?
    let calls: [PendingReview]
    let introductions: [AgentIntroductionSession.Candidate]
    let context: [ContextItem]
    let inbox: [InboxItem]
    let recordings: [CaptureNotice]
    let team: [TeamTaskDTO]
    let unsent: [TranscriptRecord]

    var count: Int {
        let items = calls.reduce(0) { $0 + $1.items.count }
        let suggestions = introductions.reduce(0) { $0 + $1.exchange.remaining }
        let prompts = (question == nil ? 0 : 1) + (place == nil ? 0 : 1)
        return items + suggestions + prompts + context.count + inbox.count + recordings.count + team.count + unsent.count
    }

    @MainActor
    init(store: Store, notices: [CaptureNotice]) {
        let now = store.sources.now()
        let question = store.question
        self.question = question
        if question == nil, let prompt = store.placeSuggestions.current, prompt.owner == store.suggestionOwner,
           store.maySuggest(prompt.start, at: now) {
            let current = store.nowCard.piece
            place = prompt.start.taskID == current?.taskId && prompt.start.nodeID == current?.actionId ? nil : prompt
        } else {
            place = nil
        }
        calls = store.pendingReviews
        introductions = store.introductionCandidates
        context = store.intake.pending.filter { $0.id != question?.contextId }
        inbox = store.inbox
        recordings = notices.filter { $0.needsReview || $0.canRetry }
        let deferred = store.replies.deferredTeamOffers(at: now)
        team = store.teamOffers.filter { !deferred.contains($0.id) }
        unsent = store.unfinishedCalls
    }
}

extension Store {
    var confirmations: ConfirmationQueue {
        var notices: [CaptureNotice] = []
        if let owner = database.owner, owner == profile?.userId, WatchLink.shared.captures.owner == owner {
            notices = WatchLink.shared.captures.notices
        }
        return ConfirmationQueue(store: self, notices: notices)
    }
}
