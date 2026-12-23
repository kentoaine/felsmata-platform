import Foundation

extension Store {
    /// ホームの1枚。計画が古い日のものなら使わない。
    var nowCard: NowCard {
        replies.held ?? resolvedCard
    }

    var resolvedCard: NowCard {
        let now = sources.now()
        guard let plan, let decision = plan.decision, plan.date == Timestamp.planDay(now) else { return planFailed || failed ? .failed : .loading }
        return NowCard.resolve(decision, tasks: tasks, declined: Set(replies.declinedActions(at: now).map(\.actionId)), now: now)
    }

    /// 今やること、または次に始まる行動。
    var nextAction: (task: TaskItem, action: TaskNode)? {
        guard let piece = nowCard.piece, let task = task(piece.taskId), let action = task.pendingAction(piece.actionId) else { return nil }
        return (task, action)
    }

    @discardableResult
    func refreshPlan(now: Date? = nil, reloadingTasks: Bool = false) async -> Bool {
        guard !Task.isCancelled, !schedulingStopped else { return false }
        let now = now ?? sources.now()
        planRequest += 1
        let request = planRequest
        let body = planRequestBody(now: now)
        async let result: DayPlanDTO? = try? api.send("POST", "/v1/plan/today", body.input)
        let list: TasksResponse? = reloadingTasks ? try? await api.get("/v1/tasks") : nil
        let response = await result
        guard !Task.isCancelled, !schedulingStopped, request == planRequest, !reloadingTasks || list != nil else { return false }
        guard let day = response else {
            planFailed = true
            if let owner = database.owner, isLoaded || list != nil {
                await FocusReminders.schedule(plan: nil, tasks: list?.tasks ?? taskRows, owner: owner, focusing: focus != nil)
            }
            await updateQuestionNotice()
            return false
        }
        adopt(day, from: body.schedule, now: now, tasks: list)
        if let owner = database.owner {
            await FocusReminders.schedule(plan: plan, tasks: taskRows, owner: owner, focusing: focus != nil)
        }
        await updateQuestionNotice()
        return !Task.isCancelled && !schedulingStopped
    }

    /// 足りない締切を1つだけ。足りない分が無ければ、過ぎた締切を出す。
    var shortage: DayDecision.Outlook? {
        let open = (plan?.decision?.outlooks ?? []).filter { task($0.taskId)?.isDone == false }
        return open.first { $0.shortageMinutes > 0 } ?? open.first { $0.outlook == .overdue }
    }

    /// 今やることの1枚に出した分を除いた、このあとの並び。
    func laterToday(after card: NowCard) -> [Slot] {
        var slots = timeline.filter { slot in
            slot.state != .past && slot.target.map { task($0.taskID)?.pendingAction($0.nodeID) != nil } != false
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
