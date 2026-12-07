import SwiftUI

enum AppTab: Hashable {
    case home, condition, tasks, call
}

enum TaskWhen {
    case today, soon
}

struct SubTask: Identifiable, Equatable {
    let id: UUID
    var title: String
    var minutes: Int
    var done = false
}

struct TaskItem: Identifiable, Equatable {
    let id: UUID
    var title: String
    var goal = ""
    var dueAt: Date?
    var due: String
    var when: TaskWhen
    var category: String
    var prepared = 0
    var subs: [SubTask]

    var doneCount: Int { subs.filter(\.done).count }
    var isDone: Bool { !subs.isEmpty && doneCount == subs.count }
    var minutesLeft: Int { subs.filter { !$0.done }.reduce(0) { $0 + $1.minutes } }
    var nextSub: SubTask? { subs.first { !$0.done } }
}

struct TaskCategory: Identifiable, Equatable {
    let serverID: UUID
    let name: String
    let color: Color
    var id: String { name }
}

struct InboxItem: Identifiable, Equatable {
    let id: UUID
    var title: String
    var symbol: String
}

enum SlotKind {
    case fixed, task, rest, sleep

    var symbol: String {
        switch self {
        case .fixed: "calendar"
        case .task: "checkmark.square"
        case .rest: "cup.and.saucer"
        case .sleep: "moon"
        }
    }
}

enum SlotState {
    case past, current, upcoming
}

struct Slot: Identifiable, Equatable {
    let id = UUID()
    var time: String
    var kind: SlotKind
    var name: String
    var state: SlotState = .upcoming

    static func == (lhs: Slot, rhs: Slot) -> Bool {
        lhs.time == rhs.time && lhs.kind == rhs.kind && lhs.name == rhs.name && lhs.state == rhs.state
    }
}

struct FocusTarget: Identifiable, Equatable {
    let taskID: UUID
    let subID: UUID
    var id: UUID { subID }
}

extension Color {
    init(hexString: String) {
        self.init(hex: UInt32(hexString.dropFirst(), radix: 16) ?? 0x6C7078)
    }
}

enum TaskMapping {
    static let palette = ["#3EC5AD", "#887DDD", "#7491D0", "#C94EB9"]

    static func dueText(_ due: Date?, now: Date, calendar: Calendar = .current) -> String {
        guard let due else { return "いつでも" }
        if calendar.isDate(due, inSameDayAs: now) { return "今日" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(due, inSameDayAs: tomorrow) { return "明日" }
        let parts = calendar.dateComponents([.month, .day], from: due)
        return "\(parts.month ?? 0)/\(parts.day ?? 0)"
    }

    static func item(_ task: TaskDTO, categories: [CategoryDTO], plannedToday: Set<UUID>, now: Date, calendar: Calendar = .current) -> TaskItem {
        let endOfToday = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now
        let dueToday = task.dueAt.map { $0 < endOfToday } ?? false
        return TaskItem(
            id: task.id, title: task.title, goal: task.goal, dueAt: task.dueAt,
            due: dueText(task.dueAt, now: now, calendar: calendar),
            when: dueToday || plannedToday.contains(task.id) ? .today : .soon,
            category: categories.first { $0.id == task.categoryId }?.name ?? "",
            prepared: task.fmPrepRequests?.filter { $0.status == "done" }.count ?? 0,
            subs: task.fmTaskSteps.sorted { $0.position < $1.position }
                .map { SubTask(id: $0.id, title: $0.title, minutes: $0.minutes, done: $0.doneAt != nil || task.status == "done") })
    }

    static func inboxSymbol(source: String) -> String {
        switch source {
        case "call": "phone"
        case "watch": "mic"
        case "mcp": "sparkles"
        case "import": "tray.and.arrow.down"
        default: "plus"
        }
    }
}

enum Timeline {
    static func dayRange(containing now: Date, calendar: Calendar) -> Range<Date> {
        guard let day = calendar.dateInterval(of: .day, for: now) else { return now..<now }
        return day.start..<day.end
    }

    private static func clipped(start: Date, end: Date, to day: Range<Date>) -> Range<Date>? {
        guard !day.isEmpty, start <= end, start < day.upperBound, end > day.lowerBound else { return nil }
        return max(start, day.lowerBound)..<min(end, day.upperBound)
    }

    static func events(_ events: [BusyInterval], in day: Range<Date>) -> [BusyInterval] {
        events.compactMap { event in
            guard let span = clipped(start: event.start, end: event.end, to: day) else { return nil }
            return BusyInterval(start: span.lowerBound, end: span.upperBound, title: event.title)
        }
    }

    static func nextEvent(in events: [BusyInterval], now: Date, calendar: Calendar = .current) -> BusyInterval? {
        let day = dayRange(containing: now, calendar: calendar)
        return Self.events(events, in: day).lazy
            .filter { $0.start > now }
            .min { $0.start < $1.start }
    }

    /// 予定・25分の集中・長めの休憩・就寝を、時刻の順に 1 本に並べる。同じタスクの集中が続くときは 1 行にまとめる。
    static func slots(plan: DayPlanDTO, taskTitles: [UUID: String], now: Date, calendar: Calendar = .current) -> [Slot] {
        struct Entry {
            var start: Date
            var end: Date
            var kind: SlotKind
            var name: String
            var taskID: UUID?
        }
        let day = dayRange(containing: now, calendar: calendar)
        var entries = events(plan.events, in: day).map {
            Entry(start: $0.start, end: $0.end, kind: .fixed, name: $0.title.isEmpty ? "予定" : $0.title)
        }
        for block in plan.blocks {
            let start = block.startDate
            let end = block.endDate
            guard let span = clipped(start: start, end: end, to: day) else { continue }
            if block.kind == "focus" {
                let name = block.taskId.flatMap { taskTitles[$0] } ?? block.title
                entries.append(Entry(start: span.lowerBound, end: span.upperBound, kind: .task, name: name, taskID: block.taskId))
            } else if end.timeIntervalSince(start) >= 10 * 60 {
                entries.append(Entry(start: span.lowerBound, end: span.upperBound, kind: .rest, name: "休憩"))
            }
        }
        entries.sort { $0.start < $1.start }
        var merged: [Entry] = []
        for entry in entries {
            if let last = merged.last, last.kind == .task, entry.kind == .task, last.taskID == entry.taskID {
                merged[merged.count - 1].end = entry.end
            } else {
                merged.append(entry)
            }
        }
        if day.contains(plan.bedtimeAt) {
            merged.append(Entry(start: plan.bedtimeAt, end: plan.bedtimeAt, kind: .sleep, name: "就寝"))
        }
        return merged.map { entry in
            let parts = calendar.dateComponents([.hour, .minute], from: entry.start)
            let state: SlotState = entry.kind != .sleep && entry.end <= now ? .past : entry.start <= now && now < entry.end ? .current : .upcoming
            return Slot(time: String(format: "%d:%02d", parts.hour ?? 0, parts.minute ?? 0), kind: entry.kind, name: entry.name, state: state)
        }
    }
}
