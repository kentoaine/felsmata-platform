import Foundation

struct TaskDayPlan: Equatable {
    struct Row: Equatable {
        let date: String
        let day: String
        let text: String
    }

    let rows: [Row]
    let unplaced: String?
    let isPartial: Bool

    init?(task: TaskItem, plan: DayPlanDTO?, now: Date, paused: Bool = false) {
        guard let plan, plan.date == Timestamp.planDay(now),
              let spread = plan.spread?.first(where: { $0.taskId == task.id }) else { return nil }
        self.init(task: task, spread: spread, planDay: plan.date, now: now, paused: paused)
    }

    init?(task: TaskItem, spread: SpreadDTO, planDay: String, now: Date, paused: Bool) {
        let calendar = Timestamp.planCalendar
        guard !task.isDone, task.dueAt.map({ $0 > now }) ?? true,
              let today = Timestamp.date(day: planDay, calendar: calendar), spread.matches(task) else { return nil }

        let remaining = spread.remainingActions ?? task.progress.total - task.doneCount
        let countsOnly = !spread.days.isEmpty && spread.days.allSatisfy { $0.steps == nil }
        guard remaining > 0 || (countsOnly && spread.remainingActions == nil) else { return nil }
        let deadline = task.dueAt.map { Timestamp.planDay($0) }
        var rows: [Row] = []
        var assigned: Set<UUID> = []
        var startsLeft = remaining
        var previousDay: String?
        for day in spread.days.sorted(by: { $0.date < $1.date }) {
            guard day.date >= planDay, deadline.map({ day.date <= $0 }) ?? true, day.date != previousDay,
                  !paused || day.date != planDay,
                  let date = Timestamp.date(day: day.date, calendar: calendar),
                  Timestamp.day(date, calendar: calendar) == day.date else { return nil }
            previousDay = day.date
            let label = TaskMapping.dueText(date, now: today, calendar: calendar)
            if countsOnly {
                if let count = day.actionCount, count != 0 {
                    guard count > 0, spread.remainingActions == nil || count <= startsLeft else { return nil }
                    if spread.remainingActions != nil { startsLeft -= count }
                    rows.append(Row(date: day.date, day: label, text: "行動 \(count)個"))
                } else if let minutes = day.minutes, minutes.isFinite, minutes > 0 {
                    rows.append(Row(date: day.date, day: label, text: day.actionCount == 0 ? "続き" : "作業"))
                }
                continue
            }
            guard let steps = day.steps, !steps.isEmpty else { return nil }
            let priorCount = assigned.count
            var seen: Set<UUID> = []
            for step in steps {
                guard step.minutes.isFinite, step.minutes > 0,
                      seen.insert(step.actionId).inserted,
                      step.continued == assigned.contains(step.actionId),
                      let action = task.pendingAction(step.actionId),
                      !action.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
                assigned.insert(action.id)
                let row = Row(date: day.date, day: label, text: step.continued ? action.title + "（続き）" : action.title)
                rows.append(row)
            }
            if let starts = day.actionCount, starts != assigned.count - priorCount { return nil }
        }
        let count = spread.unplacedActions ?? 0
        guard count >= 0, countsOnly || count == remaining - assigned.count else { return nil }
        if count > 0 {
            unplaced = "未配置 \(count)個"
        } else if (spread.unplacedMinutes ?? 0) > 0 {
            unplaced = "続きの日程は未定です"
        } else {
            unplaced = nil
        }
        guard !rows.isEmpty || unplaced != nil else { return nil }
        self.rows = rows
        isPartial = !spread.horizonComplete
    }
}
