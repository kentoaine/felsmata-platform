import Foundation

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

struct TaskHorizon: Equatable {
    enum State: Equatable {
        case overdue, short, tight, placed, partial, pending, unscheduled, refreshing

        var message: String {
            switch self {
            case .overdue: "締切を過ぎています"
            case .short: "入りきらない作業があります"
            case .tight: "締切までの余白が少なめです"
            case .partial: "読み込めた範囲までの仮案です"
            case .pending: "まだ置けていない作業があります。次の見直しで調整します"
            case .unscheduled: "開始時刻は指定しなくて大丈夫です"
            case .refreshing: "新しい配分をまだ確認できません"
            case .placed: "進み具合に合わせて組み直します"
            }
        }

        var needsAttention: Bool { self == .overdue || self == .short || self == .tight }
    }

    struct Day: Identifiable, Equatable {
        let id: String
        let label: String
        let weekdayIndex: Int
        let minutes: Double?
        let starts: Int
        let continues: Bool

        var text: String {
            if continues { return "続き" }
            return starts > 0 ? "\(starts)つ" : "作業あり"
        }
    }

    struct Week: Identifiable, Equatable {
        enum Mark: Equatable {
            case empty, work, load(Double)
        }

        let id: String
        let label: String
        var days: [Day]
        var starts: Int { days.reduce(0) { $0 + $1.starts } }
        var detail: String { days.map { "\($0.label) に\($0.text)" }.joined(separator: "、") }
        var spokenDetail: String {
            let amounts = days.compactMap(\.minutes)
            guard let peak = amounts.max(), amounts.min() != peak else { return detail }
            let dates = days.filter { $0.minutes == peak }.map(\.label).joined(separator: "と")
            return "\(detail)。\(dates)に多めに配分"
        }

        var summary: String {
            if starts == 0 { return label + (days.allSatisfy(\.continues) ? "に続き" : "に作業") }
            return "\(label) \(starts)つ"
        }

        func marks(relativeTo peakMinutes: Double?) -> [Mark] {
            var marks = Array(repeating: Mark.empty, count: 7)
            for day in days {
                if let minutes = day.minutes, let peakMinutes {
                    marks[day.weekdayIndex] = .load(minutes / peakMinutes)
                } else {
                    marks[day.weekdayIndex] = .work
                }
            }
            return marks
        }
    }

    struct Goal: Identifiable, Equatable {
        let id: UUID
        let title: String
        let dueAt: Date?
        let deadline: String
        let remaining: Int
        let next: String?
        let state: State
        let weeks: [Week]

        private var summaryWeeks: ArraySlice<Week> { weeks.prefix(2) }
        var isTentative: Bool { state == .partial || state == .pending }
        var peakMinutes: Double? { weeks.flatMap(\.days).compactMap(\.minutes).max() }
        var previewWeeks: ArraySlice<Week> {
            guard dueAt != nil, state != .overdue,
                  summaryWeeks.first?.days.first?.id != summaryWeeks.last?.days.last?.id else { return [] }
            return summaryWeeks
        }

        var summary: String {
            if state.needsAttention || weeks.isEmpty { return state.message }
            let parts = summaryWeeks.map(\.summary)
            let prefix = isTentative ? "仮案　" : ""
            return prefix + parts.joined(separator: "　") + (weeks.count > parts.count ? "　…" : "")
        }
    }

    let goals: [Goal]
    var featured: Goal? { goals.first }

    init(tasks: [TaskItem], plan: DayPlanDTO?, now: Date, failed: Bool = false, declined: Set<UUID> = []) {
        let today = Timestamp.planDay(now)
        let tomorrow = LifeBlockSchedule.planWindow(now: now)?.upperBound ?? now
        func order(_ goal: Goal) -> Int {
            switch goal.state {
            case .short: return 0
            case .tight: return 1
            case .overdue: return 4
            case .unscheduled: return 5
            default: return (goal.dueAt ?? now) >= tomorrow ? 2 : 3
            }
        }
        let current = !failed && plan?.date == today ? plan : nil
        let spreads = Dictionary((current?.spread ?? []).map { ($0.taskId, $0) }, uniquingKeysWith: { first, _ in first })
        let risks = Dictionary((current?.decision?.outlooks ?? []).map { ($0.taskId, $0) }, uniquingKeysWith: { first, _ in first })
        let next = current?.decision?.blocks.first?.taskId
        goals = tasks.compactMap { task -> Goal? in
            guard !task.isDone else { return nil }
            let pending = task.actions.filter { !$0.done }
            let spread = spreads[task.id].flatMap { item -> SpreadDTO? in
                guard item.dueAt == task.dueAt, item.remainingActions == nil || item.remainingActions == pending.count else { return nil }
                return item
            }
            let weeks = Self.weeks(spread?.days ?? [], today: today)
            let risk = risks[task.id].flatMap { risk in
                risk.dueDate == task.dueAt && (spreads[task.id] == nil || spread != nil) ? risk.outlook : nil
            }
            let state: State
            if let due = task.dueAt, due <= now || risk == .overdue { state = .overdue }
            else if task.dueAt == nil { state = .unscheduled }
            else if risk == .short { state = .short }
            else if risk == .tight { state = .tight }
            else if let spread {
                if !spread.horizonComplete || risk == .unknown { state = .partial }
                else if (spread.unplacedActions ?? 0) > 0 || (spread.unplacedMinutes ?? 0) > 0 { state = .pending }
                else { state = weeks.isEmpty ? .refreshing : .placed }
            } else { state = .refreshing }
            let deadline = task.dueAt.map { due in
                let timed = ClockTime.minutes(due) != 23 * 60 + 59
                return TaskMapping.dueText(due, now: now, includingTime: timed) + "まで"
            } ?? "締切なし"
            let action = task.nextStep(in: current?.decision, excluding: declined)
            return Goal(id: task.id, title: task.title, dueAt: task.dueAt, deadline: deadline,
                        remaining: pending.count, next: action?.title, state: state, weeks: weeks)
        }.sorted { left, right in
            if order(left) != order(right) { return order(left) < order(right) }
            if left.dueAt != right.dueAt { return (left.dueAt ?? .distantFuture) < (right.dueAt ?? .distantFuture) }
            if left.id == next || right.id == next { return left.id == next && right.id != next }
            return left.id.uuidString < right.id.uuidString
        }
    }

    static func weeks(_ placements: [SpreadDayDTO], today: String) -> [Week] {
        let calendar = Timestamp.planCalendar
        guard let anchor = Timestamp.date(day: today, calendar: calendar) else { return [] }
        let elapsed = (calendar.component(.weekday, from: anchor) + 5) % 7
        guard let monday = calendar.date(byAdding: .day, value: -elapsed, to: anchor) else { return [] }
        var result: [Week] = []
        for item in placements.sorted(by: { $0.date < $1.date }) {
            let minutes = item.minutes.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
            guard item.date >= today, (item.actionCount ?? 0) > 0 || minutes != nil,
                  let date = Timestamp.date(day: item.date, calendar: calendar),
                  Timestamp.day(date, calendar: calendar) == item.date,
                  let offset = calendar.dateComponents([.day], from: monday, to: date).day,
                  let start = calendar.date(byAdding: .day, value: offset / 7 * 7, to: monday) else { continue }
            let id = Timestamp.day(start, calendar: calendar)
            let day = Day(id: item.date, label: Self.shortDate(date, calendar: calendar),
                          weekdayIndex: offset % 7, minutes: minutes,
                          starts: max(0, item.actionCount ?? 0), continues: item.actionCount == 0)
            if result.last?.id == id { result[result.count - 1].days.append(day) }
            else {
                let label = offset < 7 ? "今週" : offset < 14 ? "来週" : Self.shortDate(start, calendar: calendar) + "の週"
                result.append(Week(id: id, label: label, days: [day]))
            }
        }
        return result
    }

    private static func shortDate(_ date: Date, calendar: Calendar) -> String {
        "\(calendar.component(.month, from: date))/\(calendar.component(.day, from: date))"
    }
}
