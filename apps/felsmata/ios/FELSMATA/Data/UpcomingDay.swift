import Foundation

struct UpcomingDay: Equatable, Identifiable {
    struct Entry: Equatable {
        enum Kind: Equatable {
            case action(String, tentative: Bool)
            case milestone(String)
            case deadline(Date)
        }

        let taskID: UUID
        let title: String
        let kind: Kind
    }

    let id: String
    let label: String
    let entries: [Entry]

    static func schedule(tasks: [TaskItem], plan: DayPlanDTO?, now: Date, paused: Set<UUID> = []) -> [Self] {
        let calendar = Timestamp.planCalendar
        let today = Timestamp.planDay(now)
        guard let anchor = Timestamp.date(day: today, calendar: calendar) else { return [] }
        let current = plan?.date == today ? plan : nil
        let milestones = Dictionary(grouping: current?.decision?.milestones ?? [], by: \.taskId)
        var days: [String: [Entry]] = [:]
        for task in tasks.sorted(using: KeyPathComparator(\.dueAt)) where !task.isDone {
            if let due = task.dueAt, due <= now { continue }
            let deadline = task.dueAt.map { Timestamp.planDay($0) }
            func add(_ kind: Entry.Kind, on date: String) {
                days[date, default: []].append(Entry(taskID: task.id, title: task.title, kind: kind))
            }
            if let due = task.dueAt, let deadline { add(.deadline(due), on: deadline) }
            guard let current else { continue }
            let spread = current.spread?.first { $0.taskId == task.id }
            if let spread, !spread.matches(task) { continue }
            if let schedule = TaskDayPlan(task: task, plan: current, now: now, paused: paused.contains(task.id)) {
                for row in schedule.rows where row.date > today {
                    add(.action(row.text, tentative: schedule.isPartial), on: row.date)
                }
            } else if let spread, spread.days.allSatisfy({ $0.steps == nil }) {
                for day in spread.days where day.date > today && (deadline.map { day.date <= $0 } ?? true) {
                    if let count = day.actionCount, count > 0 {
                        add(.action("行動 \(count)個", tentative: !spread.horizonComplete), on: day.date)
                    } else if (day.minutes ?? 0) > 0 {
                        add(.action(day.actionCount == 0 ? "続き" : "作業", tentative: !spread.horizonComplete), on: day.date)
                    }
                }
            }
            guard let deadline else { continue }
            for item in milestones[task.id, default: []] where item.latestDay >= today && item.latestDay <= deadline {
                guard let goal = task.tree.rows.first(where: { $0.id == item.goalId && !$0.node.isAction }),
                      goal.progress.done < goal.progress.total else { continue }
                add(.milestone(goal.node.title), on: item.latestDay)
            }
        }
        return days.keys.sorted().compactMap { key in
            guard let date = Timestamp.date(day: key, calendar: calendar),
                  Timestamp.day(date, calendar: calendar) == key, let entries = days[key] else { return nil }
            let label = TaskMapping.dueText(date, now: anchor, calendar: calendar)
            return UpcomingDay(id: key, label: label, entries: entries.sorted { $0.order < $1.order })
        }
    }
}

private extension UpcomingDay.Entry {
    var order: Int {
        switch kind {
        case .action: 0
        case .milestone: 1
        case .deadline: 2
        }
    }
}

extension Store {
    var upcomingDays: [UpcomingDay] {
        let now = sources.now()
        return UpcomingDay.schedule(tasks: tasks, plan: currentPlan(at: now), now: now, paused: replies.pausedTaskIDs(at: now))
    }
}
