import Foundation

extension Store {
    var focusPlaceAccess: FocusTracker.PlaceAccess {
        if profile == nil, !schedulingStopped { return .awaitingProfile }
        return canSharePlace ? .allowed : .denied
    }

    func updateFocusPlaceAccess() {
        guard profile != nil else { return }
        if !canSharePlace { stopSharingPlaces() }
        focusTracker.flush()
    }

    var showsFocus: Bool { focus != nil && !needsOnboarding }

    var focusedAction: TaskNode? {
        guard let focus else { return nil }
        return task(focus.taskID)?.actions.first { $0.id == focus.nodeID }
    }

    var focusedPreparation: Preparation? {
        focus.flatMap { target in task(target.taskID)?.preparation(for: target.nodeID) }
    }

    var focusTitles: FocusSessionLog.Titles? {
        guard let session = focusTracker.session else { return nil }
        guard let task = task(session.target.taskID), let action = focusedAction else { return session.titles }
        return .init(task: task.title, action: action.title)
    }

    var watchActionTitle: String? {
        switch focusTracker.session?.phase {
        case .working, .paused, .focusEnded:
            focusTitles.map { TaskCopy.timed($0.action, minutes: focusTracker.session?.minutes ?? FocusSessionLog.focusMinutes) }
        case .resting: "休憩中"
        case .breakEnded: TaskCopy.breakEnded
        case .completed, nil:
            nextAction.map { TaskCopy.timed($0.action.title, minutes: focusLength(of: .init(taskID: $0.task.id, nodeID: $0.action.id)).minutes) }
        }
    }

    /// 集中の長さ。いまの計画の一片、行動の見積もり、既定の順に使う。
    func focusLength(of target: FocusTarget, offered: Int? = nil) -> (minutes: Int, more: Bool) {
        let planned = nowCard.piece.flatMap { $0.target == target ? $0 : nil }
            ?? displayedPlan(at: sources.now())?.decision?.blocks.filter { $0.target == target }.min { $0.start < $1.start }
        let action = task(target.taskID)?.actions.first { $0.id == target.nodeID }
        let minutes = planned?.minutes ?? offered ?? action?.minutes ?? FocusSessionLog.focusMinutes
        let allowed = FocusSessionLog.allowedMinutes
        // 計画と通知の分数は、分けた後の長さ。見積もりだけのときは、分けられない行動だけを通しで始める。
        let isWhole = planned != nil || offered != nil || action?.splittable == false
        let longest = isWhole ? allowed.upperBound : FocusSessionLog.partMinutes
        return (min(max(minutes, allowed.lowerBound), longest), planned?.part.more ?? (minutes > longest))
    }

    func focusTarget(from notification: FocusReminders.Start) -> FocusTarget? {
        guard maySuggest(notification, at: sources.now()) else { return nil }
        let taskID = notification.taskID
        let planned = plan?.blocks.first { $0.kind == "focus" && $0.taskId == taskID }?.stepId
        let selected = nowCard.piece.flatMap { $0.taskId == taskID ? $0.actionId : nil }
        // 旧通知と翌日以降の約束には行動 ID がない。対象タスクの計画が未作成なら木の順にたどる。
        guard let nodeID = notification.nodeID ?? selected ?? planned ?? task(taskID)?.actions.first(where: { !$0.done })?.id,
              task(taskID)?.pendingAction(nodeID) != nil else { return nil }
        return FocusTarget(taskID: taskID, nodeID: nodeID)
    }

    func startFocus(from notification: FocusReminders.Start, now: Date = .now) {
        guard let target = focusTarget(from: notification) else { return }
        if !focusTracker.canStart, focus != target {
            focusStartNotice = "今の集中を終えてから始められます。"
            return
        }
        startFocus(on: target.taskID, nodeID: target.nodeID, offered: notification.minutes, now: now)
    }

    /// `offered` は通知に書いた分数。計画に同じ行動があれば、いまの計画の分数を使う。
    func startFocus(on taskID: UUID, nodeID: UUID, offered: Int? = nil, chosenMinutes: Int? = nil, now: Date = .now) {
        guard focusTracker.canStart, !editingTrees.contains(taskID), let task = task(taskID),
              let action = task.pendingAction(nodeID) else { return }
        let target = FocusTarget(taskID: taskID, nodeID: nodeID)
        var length = focusLength(of: target, offered: offered)
        if let chosenMinutes, chosenMinutes > 0 {
            let minutes = min(chosenMinutes, FocusSessionLog.allowedMinutes.upperBound)
            length = (minutes, length.more || minutes < (action.minutes ?? length.minutes))
        }
        focusTracker.start(target, titles: .init(task: task.title, action: action.title), at: now, place: sharedPlace(at: now),
                           minutes: length.minutes, more: length.more)
        if let prompt = replies.startPrompt { dismissStartPrompt(prompt) }
        if database.owner != nil { FocusReminders.withdraw(taskID, actions: [nodeID]) }
        focusStartNotice = nil
        syncFocusEffects(at: now)
    }

    @discardableResult
    func restoreFocus(now: Date = .now) -> Task<Void, Never>? {
        focusTracker.flush()
        guard let active = focusTracker.session else { return nil }
        focusTracker.apply(.tick, at: now)
        if isLoaded, active.phase != .completed, focusedAction?.done != false {
            focusTracker.apply(.abandon, at: now)
        }
        syncFocusEffects(at: now)
        return saveFocusedAction()
    }

    @discardableResult
    func handleFocus(_ event: FocusSessionLog.Event, at now: Date = .now) -> Task<Void, Never>? {
        let nextPlace = event == .continueFocus ? sharedPlace(at: now) : nil
        guard focusTracker.apply(event, at: now, nextPlace: nextPlace) else { return nil }
        focusStartNotice = nil
        syncFocusEffects(at: now)
        switch event {
        case .done: return saveFocusedAction()
        case .takeBreak:
            let end = focusTracker.session?.restUntil
            return Task { [self] in
                if let failure = await withdrawAgreedStarts(restingUntil: end, at: now) { replies.note = failure }
            }
        default: return nil
        }
    }

    /// 時間を使い切ったあとに集中を閉じる。行動は完了にせず、使った時間を届けてから計画を組み直す。
    func leaveFocus(at now: Date = .now) async {
        handleFocus(.stop, at: now)
        await focusTracker.flush()?.value
        await refreshPlan()
    }

    func completeFromLockScreen(id: UUID, at now: Date) async {
        guard let active = focusTracker.session, active.id == id,
              active.phase == .working || active.phase == .paused || active.phase == .focusEnded else { return }
        await handleFocus(.done, at: now)?.value
        await focusTracker.flush()?.value
        if database.owner != nil { await FocusPresentation.waitUntilSynced() }
    }

    @discardableResult
    func saveFocusedAction() -> Task<Void, Never>? {
        guard let active = focusTracker.session, active.needsActionSave, !savingFocusAction else { return nil }
        savingFocusAction = true
        return Task { [self] in
            defer { savingFocusAction = false }
            await waitForProgress(in: active.target.taskID)
            await updateTaskList { [self] in await persistFocusedAction(active) }
        }
    }

    private func persistFocusedAction(_ active: FocusSessionLog.Session) async {
        let target = active.target
        guard focusTracker.session?.id == active.id else { return }
        if task(target.taskID)?.isDone != true && focusedAction?.done != true {
            do {
                let saved = try await TaskProgress.action(target.nodeID, true).save(in: target.taskID, api: api)
                guard focusTracker.session?.id == active.id else { return }
                mergeTasks([saved])
                cheerCount += 1
            } catch APIClient.Failure.server(404, "node_not_found"), APIClient.Failure.server(409, "task_changed") {
                guard await reloadTree(target.taskID), focusTracker.session?.id == active.id,
                      task(target.taskID)?.pendingAction(target.nodeID) == nil else { return }
                focusTracker.confirmCompletion(active.id)
                await syncPlanReminders(at: sources.now(), syncCalls: false)
                return
            } catch {
                return
            }
        }
        focusTracker.confirmCompletion(active.id)
        if isLoaded { await refreshPlan() }
    }

    func detachFocus() {
        if focus != nil { handleFocus(.abandon) }
        focusTracker.detach()
    }

    private func syncFocusEffects(at now: Date) {
        Task { await syncPlanReminders(at: now, syncCalls: false) }
        if profile?.ringsForCalls == true { syncCallPrompts(at: now) }
        guard database.owner != nil else { return }
        let session = showsFocus ? focusTracker.session : nil
        if session?.phase == .working { FocusShield.start() } else { FocusShield.stop() }
        let titles = focusTitles
        FocusPresentation.update(session, task: titles?.task ?? "", action: titles?.action ?? "")
    }
}

@MainActor
private enum FocusPresentation {
    private static var updating: Task<Void, Never>?

    static func waitUntilSynced() async {
        while let current = updating {
            await current.value
            if current == updating { return }
        }
    }

    static func update(_ session: FocusSessionLog.Session?, task: String, action: String) {
        let previous = updating
        previous?.cancel()
        updating = Task {
            await previous?.value
            guard !Task.isCancelled else { return }
            await FocusAlarm.sync(session)
            guard !Task.isCancelled else { return }
            await FocusLiveActivity.sync(session, task: task, action: action)
        }
    }
}
