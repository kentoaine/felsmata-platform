import Foundation

extension Store {
    func currentPlan(at now: Date) -> DayPlanDTO? {
        guard !planFailed, !failed, plan?.date == Timestamp.planDay(now) else { return nil }
        return displayedPlan(at: now)
    }

    func dayPlan(for task: TaskItem) -> TaskDayPlan? {
        let now = sources.now()
        return TaskDayPlan(task: task, plan: currentPlan(at: now), now: now, paused: replies.isPaused(task, at: now))
    }

    func nextStep(for task: TaskItem) -> TaskNode? {
        let now = sources.now()
        let declined = Set(replies.exclusions(for: [task], at: now).map(\.actionId))
        return task.nextStep(in: currentPlan(at: now)?.decision, excluding: declined)
    }

    /// ホームの1枚。計画が古い日のものなら使わない。
    var nowCard: NowCard {
        replies.held ?? resolvedCard
    }

    var resolvedCard: NowCard {
        let now = sources.now()
        let display = morningDisplay(at: now)
        guard let plan = display.plan, let decision = plan.decision, plan.date == Timestamp.planDay(now) else { return planFailed || failed ? .failed : .loading }
        let card = NowCard.resolve(decision, tasks: tasks, declined: Set(replies.exclusions(for: tasks, at: now).map(\.actionId)), now: now)
        if case .clear = card, display.missed { return .missedApproval }
        return card
    }

    /// 今やること、または次に始まる行動。
    var nextAction: (task: TaskItem, action: TaskNode)? {
        guard let piece = nowCard.piece, let task = task(piece.taskId), let action = task.pendingAction(piece.actionId) else { return nil }
        return (task, action)
    }

    @discardableResult
    func refreshPlan(now: Date? = nil, reloadingTasks: Bool = false, recoveryOnly: Bool = false, syncCalls: Bool = true) async -> Bool {
        guard !Task.isCancelled, !schedulingStopped else { return false }
        let now = now ?? sources.now()
        if recoveryOnly {
            guard planningReads == 0, hrvObserverOwner != nil else { return false }
        } else {
            planningReads += 1
            planRequest += 1
        }
        defer { if !recoveryOnly { planningReads -= 1 } }
        let request = planRequest
        let paused = replies.pausedTaskIDs(at: now)
        let needsListFirst = !paused.isEmpty && (reloadingTasks || !paused.isSubset(of: tasks.map(\.id)))
        var list: TasksResponse?
        if needsListFirst {
            list = try? await api.get("/v1/tasks")
            guard !Task.isCancelled, !schedulingStopped, request == planRequest else { return false }
            guard let list else {
                await planUnavailable(at: now, rows: taskRows)
                return false
            }
            apply(list, now: now)
        }
        let activeRequest = planRequest
        let adjustment = recoveryAdjustment(at: now)
        let body = planRequestBody(now: now, for: .today)
        async let result: DayPlanDTO? = try? api.send("POST", "/v1/plan/today", body.input)
        if reloadingTasks && !needsListFirst { list = try? await api.get("/v1/tasks") }
        let response = await result
        guard !Task.isCancelled, !schedulingStopped, activeRequest == planRequest else { return false }
        if recoveryOnly, adjustment != recoveryAdjustment(at: sources.now()) || hrvObserverOwner == nil { return false }
        guard let day = response, !reloadingTasks || list != nil else {
            if !recoveryOnly { await planUnavailable(at: now, rows: list?.tasks ?? taskRows) }
            return false
        }
        adopt(day, from: body.schedule, now: now, tasks: needsListFirst ? nil : list)
        recoverySync.applied = adjustment
        await syncPlanReminders(at: now, syncCalls: syncCalls)
        return !Task.isCancelled && !schedulingStopped
    }

    func syncPlanReminders(at now: Date, syncCalls: Bool = true) async {
        guard !schedulingStopped else { return }
        if let owner = database.owner {
            await FocusReminders.schedule(plan: reminderPlan(at: now), tasks: reminderRows(taskRows, at: now),
                                          owner: owner, focusing: !focusTracker.canStart)
        }
        await updateQuestionNotice()
        if syncCalls && sharesCallPlan { await scheduleCalls(now: now) }
    }

    func reminderPlan(at now: Date) -> DayPlanDTO? {
        guard var day = currentPlan(at: now) else { return nil }
        let declined = replies.declinedActions(at: now)
        day.blocks.removeAll { block in
            declined.contains { $0.actionId == block.stepId && block.startDate < $0.until }
        }
        return day
    }

    func reminderRows(_ rows: [TaskDTO], at now: Date) -> [TaskDTO] {
        let hasPlan = currentPlan(at: now) != nil
        let paused = mutedTasks(at: now)
        let waiting = waitingActions()
        let available = rows.filter { row in
            let fixed = row.plannedAt.flatMap { $0 > now ? $0 : nil }
            if paused.contains(row.id) && fixed == nil { return false }
            if fixed == nil && hasPlan { return true }
            return !replies.declinedWithin(row.fmTaskNodes ?? task(row.id)?.actions ?? [], at: fixed ?? now)
        }
        guard !waiting.isEmpty else { return available }
        let blocks = currentPlan(at: now)?.blocks ?? []
        return available.map { original in
            var row = original
            let first = blocks.first { $0.kind == "focus" && $0.taskId == row.id }?.stepId
                ?? task(row.id)?.actions.first(where: { !$0.done })?.id
            if let first, waiting.contains(first) { row.plannedAt = nil }
            row.fmTaskNodes?.removeAll { waiting.contains($0.id) }
            return row
        }
    }

    private func planUnavailable(at now: Date, rows: [TaskDTO]) async {
        planFailed = true
        if let owner = database.owner, isLoaded || !rows.isEmpty {
            await FocusReminders.schedule(plan: nil, tasks: reminderRows(rows, at: now), owner: owner, focusing: !focusTracker.canStart)
        }
        await updateQuestionNotice()
    }

    private var shortages: [DayDecision.Outlook] {
        let plan = currentPlan(at: sources.now())
        return (plan?.decision?.outlooks ?? []).filter { outlook in
            guard let task = task(outlook.taskId), !task.isDone, task.dueAt == outlook.dueDate else { return false }
            if let count = plan?.spread?.first(where: { $0.taskId == task.id })?.remainingActions,
               count != task.progress.total - task.doneCount { return false }
            return outlook.shortageMinutes > 0 || outlook.outlook == .overdue
        }
    }

    func shortage(for taskID: UUID) -> DayDecision.Outlook? {
        shortages.first { $0.taskId == taskID }
    }

    /// 足りない締切を1つだけ。足りない分が無ければ、過ぎた締切を出す。
    var shortage: DayDecision.Outlook? {
        let open = shortages
        return open.first { $0.shortageMinutes > 0 } ?? open.first { $0.outlook == .overdue }
    }

    func retryPlan() async {
        failed = false
        planFailed = false
        await load()
    }

    /// 送った予定の題名を端末で戻し、計画として使い始める。
    func adopt(_ response: DayPlanDTO, from schedule: LifeBlockSchedule.Plan, now: Date, tasks list: TasksResponse? = nil) {
        var day = response
        for i in day.events.indices where schedule.events.indices.contains(i) {
            let local = schedule.events[i]
            if Timestamp.format(local.start) == Timestamp.format(day.events[i].start),
               Timestamp.format(local.end) == Timestamp.format(day.events[i].end) { day.events[i].title = local.title }
        }
        if day.decision == nil {
            var decision = DayDecision(legacy: day)
            if let until = replies.restUntil(at: now) { decision.next = .rest(until: until) }
            day.decision = decision
        }
        plan = day
        planFailed = false
        sentSchedule = schedule
        if let list { apply(list, now: now) } else { rebuild(now: now) }
    }
}
