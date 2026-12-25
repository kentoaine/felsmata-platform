import Foundation

struct TaskDayPlan: Equatable {
    struct Row: Equatable {
        let date: String
        let day: String
        let text: String
    }

    let rows: [Row]
    let firstFuture: Row?
    let unplaced: String?
    let isPartial: Bool

    init?(task: TaskItem, plan: DayPlanDTO?, now: Date, paused: Bool = false) {
        let calendar = Timestamp.planCalendar
        guard !task.isDone, task.dueAt.map({ $0 > now }) ?? true,
              let plan, plan.date == Timestamp.planDay(now),
              let today = Timestamp.date(day: plan.date, calendar: calendar),
              let spread = plan.spread?.first(where: { $0.taskId == task.id }),
              spread.matches(task), let remaining = spread.remainingActions, remaining > 0 else { return nil }

        let deadline = task.dueAt.map { Timestamp.planDay($0) }
        var rows: [Row] = []
        var future: Row?
        var assigned: Set<UUID> = []
        var previousDay: String?
        for day in spread.days.sorted(by: { $0.date < $1.date }) {
            guard day.date >= plan.date, deadline.map({ day.date <= $0 }) ?? true, day.date != previousDay,
                  !paused || day.date != plan.date,
                  let date = Timestamp.date(day: day.date, calendar: calendar),
                  Timestamp.day(date, calendar: calendar) == day.date,
                  let steps = day.steps, !steps.isEmpty else { return nil }
            previousDay = day.date
            let label = TaskMapping.dueText(date, now: today, calendar: calendar)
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
                if future == nil && day.date > plan.date { future = row }
                rows.append(row)
            }
            if let starts = day.actionCount, starts != assigned.count - priorCount { return nil }
        }
        let count = spread.unplacedActions ?? 0
        guard count == remaining - assigned.count else { return nil }
        if count > 0 {
            unplaced = "未配置 \(count)個"
        } else if (spread.unplacedMinutes ?? 0) > 0 {
            unplaced = "続きの日程は未定です"
        } else {
            unplaced = nil
        }
        guard !rows.isEmpty || unplaced != nil else { return nil }
        self.rows = rows
        firstFuture = future
        isPartial = !spread.horizonComplete
    }
}
