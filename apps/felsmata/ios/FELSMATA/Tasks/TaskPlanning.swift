import Foundation

extension DayPlanDTO {
    func startDay(for task: TaskItem) -> DayDecision.StartBy? {
        guard task.state == .notStarted, let due = task.dueAt,
              let decision, let outlook = decision.outlooks.first(where: { $0.taskId == task.id }),
              outlook.dueDate == due, outlook.outlook == .ok || outlook.outlook == .tight,
              let start = decision.startBy.first(where: { $0.taskId == task.id }),
              let day = start.day, day <= Timestamp.planDay(due),
              (start.state == .today && day == date) || (start.state == .ahead && day > date) else { return nil }
        return start
    }
}

extension DayDecision.StartBy {
    var text: String? {
        if state == .today { return "今日が始める日" }
        let calendar = Timestamp.planCalendar
        guard state == .ahead, let day, let date = Timestamp.date(day: day, calendar: calendar),
              Timestamp.day(date, calendar: calendar) == day else { return nil }
        return "\(calendar.component(.month, from: date))/\(calendar.component(.day, from: date)) に始める"
    }
}

extension SpreadDTO {
    func matches(_ task: TaskItem) -> Bool {
        taskId == task.id && dueAt == task.dueAt &&
            (remainingActions == nil || remainingActions == task.progress.total - task.doneCount)
    }
}

extension TaskItem {
    func nextStep(in decision: DayDecision?, excluding declined: Set<UUID>) -> TaskNode? {
        guard !isDone else { return nil }
        func pending(_ piece: DayDecision.Piece) -> TaskNode? {
            guard piece.taskId == id, !declined.contains(piece.actionId) else { return nil }
            return pendingAction(piece.actionId)
        }
        switch decision?.next {
        case .start(let piece), .wait(let piece):
            if let action = pending(piece) { return action }
        default: break
        }
        if let first = decision?.blocks.filter({ pending($0) != nil }).min(by: { $0.start < $1.start }) {
            return pendingAction(first.actionId)
        }
        return actions.first { !$0.done && !declined.contains($0.id) }
    }

    func canPauseForToday(at now: Date) -> Bool {
        guard !isDone, let end = LifeBlockSchedule.planWindow(now: now)?.upperBound,
              actions.contains(where: { !$0.done }) else { return false }
        if let dueAt, dueAt <= end { return false }
        if let plannedAt, plannedAt >= now { return false }
        return true
    }
}
