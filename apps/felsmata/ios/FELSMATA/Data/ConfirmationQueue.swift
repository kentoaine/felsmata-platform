import Foundation

struct ConfirmationQueue {
    struct TaskPrompt: Identifiable {
        let taskID: UUID
        let title: String
        let question: TaskQuestion
        var id: UUID { question.id }
    }

    let question: DayDecision.Question?
    let taskPrompts: [TaskPrompt]
    let briefs: [BriefPrompt]
    let place: PlaceSuggestion?
    let calls: [PendingReview]
    let agreements: [UnconfirmedAgreements]
    let introductions: [AgentIntroductionSession.Candidate]
    let context: [ContextItem]
    let inbox: [InboxItem]
    let recordings: [CaptureNotice]
    let team: [TeamTaskDTO]
    let unsent: [TranscriptRecord]

    var count: Int {
        let items = calls.reduce(agreements.count) { $0 + $1.items.count }
        let suggestions = introductions.reduce(0) { $0 + $1.exchange.remaining }
        let prompts = (question == nil ? 0 : 1) + (place == nil ? 0 : 1)
        return items + suggestions + prompts + briefs.count + taskPrompts.count + context.count + inbox.count + recordings.count + team.count + unsent.count
    }

    @MainActor
    init(store: Store, notices: [CaptureNotice]) {
        let now = store.sources.now()
        let question = store.question
        self.question = question
        let muted = store.mutedTasks(at: now)
        let plan = store.currentPlan(at: now)
        let dates = Set([Timestamp.planDay(now), Timestamp.planDay(now.addingTimeInterval(86_400))])
        let blocks = plan.map { ($0.decision ?? DayDecision(legacy: $0)).blocks } ?? []
        let placed = Dictionary(grouping: blocks.filter { dates.contains(Timestamp.planDay($0.startDate)) }, by: \.taskId)
        briefs = store.tasks.compactMap { task in
            guard !muted.contains(task.id), let item = BriefPrompt(task),
                  store.replies.confirmedBriefs[task.id] != item.id,
                  task.plannedAt.map({ dates.contains(Timestamp.planDay($0)) }) == true
                    || placed[task.id]?.contains(where: { task.pendingAction($0.actionId) != nil }) == true
                    || TaskDayPlan(task: task, plan: plan, now: now)?.rows.contains(where: { dates.contains($0.date) }) == true
            else { return nil }
            return item
        }
        let plannedPrompt = question.flatMap { prompt -> UUID? in
            guard prompt.id.hasPrefix("task-") else { return nil }
            return UUID(uuidString: String(prompt.id.dropFirst("task-".count)))
        }
        taskPrompts = store.tasks.flatMap { task -> [TaskPrompt] in
            guard !task.questions.isEmpty, !task.isDone, !muted.contains(task.id) else { return [] }
            return task.questions.filter { $0.id != plannedPrompt }.map {
                TaskPrompt(taskID: task.id, title: task.title, question: $0)
            }
        }
        if question == nil, let prompt = store.placeSuggestions.current, prompt.owner == store.suggestionOwner,
           store.maySuggest(prompt.start, at: now) {
            let current = store.nowCard.piece
            place = prompt.start.taskID == current?.taskId && prompt.start.nodeID == current?.actionId ? nil : prompt
        } else {
            place = nil
        }
        calls = store.pendingReviews
        agreements = store.unconfirmedAgreements
        introductions = store.introductionCandidates
        context = store.intake.pending.filter { $0.id != question?.contextId }
        inbox = store.inbox
        recordings = notices.filter { $0.needsReview || $0.canRetry }
        let deferred = store.replies.deferredTeamOffers(at: now)
        team = store.teamOffers.filter { !deferred.contains($0.id) }
        unsent = store.unfinishedCalls.filter { !store.summarizingCallIDs.contains($0.callId) }
    }
}

extension Store {
    func openConfirmations() {
        showsSettings = false
        showsCapacity = false
        tab = .home
        showsConfirmations = true
    }

    var confirmations: ConfirmationQueue {
        var notices: [CaptureNotice] = []
        if let owner = database.owner, owner == profile?.userId, WatchLink.shared.captures.owner == owner {
            notices = WatchLink.shared.captures.notices
        }
        return ConfirmationQueue(store: self, notices: notices)
    }
}
