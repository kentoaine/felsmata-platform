import Foundation

/// 「今やること」への返事と、余力の自己申告。どれも計画の入力を変えて組み直すだけで、計画を端末で作らない。
extension Store {
    /// 組み直しを待つ上限。過ぎたら、手元の計画から次の1つを出す。
    static let replanLimit: Duration = .seconds(3)

    func startNow(_ piece: DayDecision.Piece, at start: Date = .now) {
        let previous = focusTracker.session?.id
        startFocus(on: piece.taskId, nodeID: piece.actionId, now: start)
        guard let session = focusTracker.session, session.id != previous else { return }
        send(Reaction(.started, to: piece, at: sources.now()))
    }

    func declineNow(_ piece: DayDecision.Piece) async {
        await declineNow(piece.target, minutes: piece.minutes)
    }

    func declineNow(_ target: FocusTarget, minutes: Int) async {
        let now = sources.now()
        guard !schedulingStopped, maySuggest(.init(taskID: target.taskID, nodeID: target.nodeID), at: now) else { return }
        let card = nowCard
        decline(target, at: now)
        send(Reaction(.notNow, for: target, minutes: minutes, at: now))
        await reportDecline(target, at: now)
        await replan(holding: card, now: now)
        guard replies.awaitingReason?.actionId == target.nodeID else { return }
        askAboutStart(target, afterDecline: true)
        if startPrompt?.target != target { releaseReaction() }
    }

    private func decline(_ target: FocusTarget, at now: Date) {
        replies.decline(target.nodeID, now: now)
        if database.owner != nil { FocusReminders.withdraw(target.taskID, actions: [target.nodeID]) }
    }

    func lightenNow(_ piece: DayDecision.Piece) async {
        let now = sources.now()
        let card = nowCard
        replies.lighten(now: now)
        // すでに軽いなら、同じ物をもう一度出さない。
        if piece.isLight { decline(piece.target, at: now) }
        send(Reaction(.lighter, to: piece, at: now))
        let replanned = await replan(holding: card, now: now)
        if !replanned || resolvedCard.piece.map({ $0.actionId == piece.actionId && $0.minutes >= piece.minutes }) == true {
            replies.decline(piece.actionId, now: now)
        }
    }

    func canChangePause(for task: TaskItem, at now: Date) -> Bool {
        task.canPauseForToday(at: now) && replies.held == nil && focus?.taskID != task.id
            && !editingTrees.contains(task.id) && !schedulingStopped
    }

    @discardableResult
    func pauseForToday(_ taskID: UUID, paused: Bool, on day: String? = nil) async -> String? {
        let now = sources.now()
        guard day == nil || day == Timestamp.planDay(now),
              let task = task(taskID), canChangePause(for: task, at: now) else { return nil }
        let before = currentPlan(at: now)
        let card = nowCard
        releaseReaction()
        replies.setPaused(paused, taskID: taskID, at: now)
        if paused {
            if let current = placeSuggestions.current, current.start.taskID == taskID { placeSuggestions.dismiss(current) }
            if database.owner != nil { FocusReminders.withdraw(taskID, actions: task.actions.map(\.id)) }
        }
        replies.note = nil
        async let unsent = paused ? withdrawAgreedStart(of: taskID, at: now) : restoreAgreedStart(of: taskID, at: now)
        let accepted = await replan(holding: card, now: now)
        let failure = await unsent
        guard Timestamp.planDay(sources.now()) == Timestamp.planDay(now) else { return nil }
        if accepted, let plan = currentPlan(at: now) {
            if let risk = shortage(for: taskID) {
                let warning = HomeCopy.shortage(risk, title: task.title, now: now)
                replies.note = "\(warning.title)、\(warning.detail)"
            } else if let before {
                replies.note = PlanChange.line(from: before, to: plan, now: now, taskID: taskID)
            } else {
                replies.note = "新しい配分に更新しました"
            }
        } else {
            replies.note = "新しい配分はまだ届いていません"
        }
        addNote(failure)
        if paused && replies.isPaused(task, at: now) { replies.lastPause = taskID }
        return replies.note
    }

    func feel(_ feeling: DayReplies.Feeling) async {
        let now = sources.now()
        let card = nowCard
        let before = displayedPlan(at: now)
        releaseReaction()
        replies.feel(feeling, now: now)
        replies.note = nil
        let rest = replies.restUntil(at: now)
        async let unsent = withdrawAgreedStarts(restingUntil: rest, at: now)
        let replanned = await replan(holding: card, now: now)
        if !replanned, let rest { plan?.decision?.next = .rest(until: rest) }
        if replanned, let before, let after = displayedPlan(at: now) { replies.note = PlanChange.line(from: before, to: after, now: now) }
        addNote(await unsent)
    }

    private func addNote(_ line: String?) {
        guard let line else { return }
        replies.note = [replies.note, line].compactMap { $0 }.joined(separator: "\n")
    }

    /// 足りない締切のために、後に回せる行動を今日の間だけ計画から外す。開始を決めてあった物も含む。
    func setAsideOthers(for outlook: DayDecision.Outlook, actionID: UUID? = nil) async {
        let now = sources.now()
        let before = displayedPlan(at: now)
        let others = (before?.decision?.blocks ?? []).filter { piece in
            (actionID == nil || piece.actionId == actionID) && piece.taskId != outlook.taskId
                && !piece.reasons.contains { $0.kind == .mustToday || $0.kind == .dueSoon }
                && (!piece.agreed || task(piece.taskId)?.dueAt.map { $0 > max(outlook.dueDate, now.addingTimeInterval(86_400)) } != false)
        }
        guard !others.isEmpty, let endOfDay = LifeBlockSchedule.planWindow(now: now)?.upperBound else {
            tab = .tasks
            return
        }
        let card = nowCard
        for piece in others { replies.decline(piece.actionId, now: now, until: endOfDay) }
        guard await replan(holding: card, now: now), let before, let after = displayedPlan(at: now) else { return }
        replies.note = PlanChange.line(from: before, to: after, now: now)
    }

    @discardableResult
    private func replan(holding card: NowCard, now: Date) async -> Bool {
        replies.held = card
        defer { replies.held = nil }
        return await BackgroundSync.within(Self.replanLimit, fallback: false) { [self] in await refreshPlan(now: now) }
    }

    /// 計画についての質問に答える。答えは1度だけ反映され、組み直した計画が返る。
    func answer(_ question: DayDecision.Question, with option: DayDecision.Question.Option) async {
        guard replies.answering == nil, !schedulingStopped else { return }
        struct Input: Encodable { let optionId: String; let day: DayInput }
        struct Response: Decodable { let plan: DayPlanDTO; let changed: String; let structured: ContextItemDTO.Structured? }
        let now = sources.now()
        let path = question.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) ?? question.id
        replies.answering = option.id
        replies.answerFailed = false
        defer { replies.answering = nil }
        questionNotices.respond(to: question.id, now: now)
        planRequest += 1
        let request = planRequest
        let body = planRequestBody(now: now, for: .question)
        do {
            let response: Response = try await api.send("POST", "/v1/questions/\(path)/answer", Input(optionId: option.id, day: body.input))
            // 答えで締切や行動も変わるので、計画と一緒に読み直す。
            let tasks: TasksResponse? = try? await api.get("/v1/tasks")
            guard !schedulingStopped else { return }
            let isLatest = request == planRequest
            let replanning = try place(response.structured, answering: question)
            replies.note = response.changed
            if question.topic == .evening { openProgress() }
            if isLatest { adopt(response.plan, from: body.schedule, now: now, tasks: tasks) }
            if let replanning {
                await replanning.value
            } else if isLatest {
                await syncPlanReminders(at: now)
            } else {
                await refreshPlan(reloadingTasks: true)
            }
        } catch APIClient.Failure.server(let status, _) where [404, 409, 410].contains(status) {
            await refreshPlan(reloadingTasks: true)
        } catch {
            replies.answerFailed = true
        }
    }

    // MARK: - 返事の送信

    private func send(_ reaction: Reaction) {
        replies.add(reaction)
        sendReactions()
    }

    func releaseReaction(_ reason: Reaction.Reason? = nil) {
        replies.releaseReason(reason)
        sendReactions()
    }

    @discardableResult
    func sendReactions() -> Task<Void, Never>? {
        if let sending = replies.sending { return sending }
        guard !replies.queue.isEmpty, !schedulingStopped else { return nil }
        let task = Task { [self] in
            defer { replies.sending = nil }
            while let reaction = replies.queue.first, !Task.isCancelled, !schedulingStopped {
                do {
                    try await api.send("POST", "/v1/recommendations/reactions", reaction)
                } catch APIClient.Failure.server(let status, _) where [400, 404, 409, 422].contains(status) {
                    Self.logger.error("reaction_rejected")
                } catch {
                    return
                }
                replies.remove(reaction)
            }
        }
        replies.sending = task
        return task
    }
}
