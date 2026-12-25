import Foundation

extension Store {
    func currentPlan(at now: Date) -> DayPlanDTO? {
        guard !planFailed, !failed, plan?.date == Timestamp.planDay(now) else { return nil }
        return plan
    }

    func visibleSpread(for task: TaskItem) -> SpreadDTO? {
        let now = sources.now()
        guard !task.isDone,
              let spread = currentPlan(at: now)?.spread?.first(where: { $0.matches(task) }),
              let remaining = spread.remainingActions, remaining > 0,
              !replies.isPaused(task, at: now) || !spread.days.contains(where: { $0.date == Timestamp.planDay(now) })
        else { return nil }
        return spread
    }

    func dayPlan(for task: TaskItem) -> TaskDayPlan? {
        let now = sources.now()
        return TaskDayPlan(task: task, plan: currentPlan(at: now), now: now, paused: replies.isPaused(task, at: now))
    }

    func horizonLine(_ goal: TaskHorizon.Goal) -> String {
        if let risk = shortage(for: goal.id) {
            return HomeCopy.shortage(risk, title: goal.title, now: sources.now()).detail
        }
        guard !goal.state.needsAttention, let task = task(goal.id),
              let row = dayPlan(for: task)?.firstFuture else { return goal.summary }
        return (goal.isTentative ? "仮案　" : "") + row.day + "　" + row.text
    }

    var taskHorizon: TaskHorizon {
        let now = sources.now()
        let declined = Set(replies.exclusions(for: tasks, at: now).map(\.actionId))
        return TaskHorizon(tasks: tasks, plan: currentPlan(at: now), now: now, declined: declined)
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
        guard let plan, let decision = plan.decision, plan.date == Timestamp.planDay(now) else { return planFailed || failed ? .failed : .loading }
        return NowCard.resolve(decision, tasks: tasks, declined: Set(replies.exclusions(for: tasks, at: now).map(\.actionId)), now: now)
    }

    /// 今やること、または次に始まる行動。
    var nextAction: (task: TaskItem, action: TaskNode)? {
        guard let piece = nowCard.piece, let task = task(piece.taskId), let action = task.pendingAction(piece.actionId) else { return nil }
        return (task, action)
    }

    @discardableResult
    func refreshPlan(now: Date? = nil, reloadingTasks: Bool = false, recoveryOnly: Bool = false) async -> Bool {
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
        let body = planRequestBody(now: now)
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
        if let owner = database.owner {
            await FocusReminders.schedule(plan: plan, tasks: reminderRows(taskRows, at: now), owner: owner, focusing: focus != nil)
        }
        await updateQuestionNotice()
        return !Task.isCancelled && !schedulingStopped
    }

    func reminderRows(_ rows: [TaskDTO], at now: Date) -> [TaskDTO] {
        let paused = mutedTasks(at: now)
        return rows.filter { row in
            let fixed = row.plannedAt.flatMap { $0 > now ? $0 : nil }
            if paused.contains(row.id) && fixed == nil { return false }
            if fixed == nil && currentPlan(at: now) != nil { return true }
            return !replies.declinedWithin(row.fmTaskNodes ?? task(row.id)?.actions ?? [], at: fixed ?? now)
        }
    }

    private func planUnavailable(at now: Date, rows: [TaskDTO]) async {
        planFailed = true
        if let owner = database.owner, isLoaded || !rows.isEmpty {
            await FocusReminders.schedule(plan: nil, tasks: reminderRows(rows, at: now), owner: owner, focusing: focus != nil)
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

    /// 今やることの1枚に出した分を除いた、このあとの並び。
    func laterToday(after card: NowCard) -> [Slot] {
        let now = sources.now()
        var slots = timeline.filter { slot in
            guard slot.state != .past else { return false }
            guard let target = slot.target else { return true }
            guard let task = task(target.taskID), task.pendingAction(target.nodeID) != nil else { return false }
            return !replies.isPaused(task, at: now)
        }
        if let target = card.piece?.target, let shown = slots.firstIndex(where: { $0.target == target }) { slots.remove(at: shown) }
        return slots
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
