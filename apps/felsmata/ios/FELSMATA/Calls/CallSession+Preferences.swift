import Foundation

extension CallSession {
    func finishPreferences(_ selection: ReviewSelection, fromWatch: Bool) async -> String? {
        if let pause = selection.pause, !Task.isCancelled, !store.schedulingStopped {
            if store.failed, pause.day == Timestamp.planDay(store.sources.now()) {
                return "進み具合は反映しました。タスクを読み込めなかったため、休止はまだです。もう一度保存してください。"
            }
            if pause.isCurrent(in: store, afterApproval: true) {
                await store.pauseForToday(pause.taskID, paused: true, on: pause.day)
            }
        }
        if !fromWatch, let start = selection.latestPlannedStart, start > .now {
            await store.updateReminderAccess(.plannedTask)
        }
        return nil
    }

    func refreshPauseOption() {
        guard !isApplying, !selectionLocked, let index = items.firstIndex(where: { $0.pause != nil }),
              items[index].pause?.isCurrent(in: store) == false else { return }
        items[index].pause = nil
    }
}
