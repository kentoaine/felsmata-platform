import Foundation

extension Store {
    var focusedAction: TaskNode? {
        guard let focus else { return nil }
        return task(focus.taskID)?.actions.first { $0.id == focus.nodeID }
    }

    var watchActionTitle: String? {
        switch focusTracker.session?.phase {
        case .working, .paused, .focusEnded: focusedAction?.title
        case .resting: "休憩中"
        case .breakEnded: TaskCopy.breakEnded
        case .completed, nil: nextAction?.action.title
        }
    }

    func startFocus(from notification: FocusReminders.Start, now: Date = .now) {
        let taskID = notification.taskID
        let planned = plan?.blocks.first { $0.kind == "focus" && $0.taskId == taskID }?.stepId
        let selected = plan?.nextAction.flatMap { $0.taskId == taskID ? $0.nodeId : nil }
        // 旧通知と翌日以降の約束には行動 ID がない。対象タスクの計画が未作成なら木の順にたどる。
        guard let nodeID = notification.nodeID ?? selected ?? planned ?? task(taskID)?.actions.first(where: { !$0.done })?.id else { return }
        startFocus(on: taskID, nodeID: nodeID, now: now)
    }

    func startFocus(on taskID: UUID, nodeID: UUID, now: Date = .now) {
        guard !editingTrees.contains(taskID), task(taskID)?.pendingAction(nodeID) != nil else { return }
        focusTracker.start(FocusTarget(taskID: taskID, nodeID: nodeID), at: now)
        syncFocusEffects()
    }

    func restoreFocus(now: Date = .now) {
        focusTracker.flush()
        guard let active = focusTracker.session else { return }
        focusTracker.apply(.tick, at: now)
        if isLoaded, active.phase != .completed, focusedAction?.done != false {
            focusTracker.apply(.abandon, at: now)
        }
        syncFocusEffects()
        if focusTracker.session?.needsActionSave == true { saveFocusedAction() }
    }

    @discardableResult
    func handleFocus(_ event: FocusSessionLog.Event, at now: Date = .now) -> Task<Void, Never>? {
        guard focusTracker.apply(event, at: now) else { return nil }
        syncFocusEffects()
        return event == .done ? saveFocusedAction() : nil
    }

    func completeFromLockScreen(id: UUID, at now: Date) async {
        guard let active = focusTracker.session, active.id == id,
              active.phase == .working || active.phase == .paused || active.phase == .focusEnded else { return }
        await handleFocus(.done, at: now)?.value
        await focusTracker.flush()?.value
    }

    @discardableResult
    func saveFocusedAction() -> Task<Void, Never>? {
        guard let active = focusTracker.session, active.needsActionSave, !savingFocusAction else { return nil }
        savingFocusAction = true
        return Task { [self] in
            defer { savingFocusAction = false }
            let target = active.target
            await waitForProgress(in: target.taskID)
            guard focusTracker.session?.id == active.id else { return }
            if focusedAction?.done != true {
                guard task(target.taskID)?.isDone != true else { return }
                do {
                    let saved = try await TaskProgress.action(target.nodeID, true).save(in: target.taskID, api: api)
                    guard focusTracker.session?.id == active.id else { return }
                    mergeTasks([saved])
                    cheerCount += 1
                } catch APIClient.Failure.server(409, "task_changed") {
                    if await reloadTree(target.taskID), focusedAction?.done == true {
                        focusTracker.confirmCompletion(active.id)
                    }
                    return
                } catch {
                    return
                }
            }
            focusTracker.confirmCompletion(active.id)
            if isLoaded { await refreshPlan() }
        }
    }

    func detachFocus() {
        if focus != nil { handleFocus(.abandon) }
        focusTracker.detach()
    }

    private func syncFocusEffects() {
        guard database.owner != nil else { return }
        let session = focusTracker.session
        if session?.phase == .working { FocusShield.start() } else { FocusShield.stop() }
        let title = session.flatMap { task($0.target.taskID)?.title } ?? ""
        FocusPresentation.update(session, task: title, action: focusedAction?.title ?? "")
    }
}

@MainActor
private enum FocusPresentation {
    static var updating: Task<Void, Never>?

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
