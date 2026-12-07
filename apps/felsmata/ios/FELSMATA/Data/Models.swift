import SwiftUI

enum AppTab: Hashable {
    case home, condition, tasks, call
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
    var completedAt: Date?
    var isPlannedToday: Bool
    var category: String
    var statusIsDone: Bool
    var prepared = 0
    var subs: [SubTask]

    var due: String { TaskMapping.dueText(dueAt, now: .now) }
    var isDone: Bool { state == .done }
    var doneCount: Int { subs.filter(\.done).count }
    var minutesLeft: Int { subs.filter { !$0.done }.reduce(0) { $0 + $1.minutes } }
    var nextSub: SubTask? { subs.first { !$0.done } }

    mutating func setStep(_ id: UUID, done: Bool, now: Date = .now) {
        guard let index = subs.firstIndex(where: { $0.id == id }) else { return }
        subs[index].done = done
        if !done {
            statusIsDone = false
            completedAt = nil
        } else if completedAt == nil && isDone {
            completedAt = now
        }
    }
}

struct TaskCategory: Identifiable, Equatable {
    let serverID: UUID
    let name: String
    let color: Color
    var id: String { name }
}

extension TasksResponse {
    static let completedLimit = 30

    var completedPageIsFull: Bool {
        tasks.filter { $0.status == "done" }.count == Self.completedLimit
    }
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

    static func item(_ task: TaskDTO, categories: [CategoryDTO], plannedToday: Set<UUID>) -> TaskItem {
        let statusIsDone = task.status == "done"
        return TaskItem(
            id: task.id, title: task.title, goal: task.goal, dueAt: task.dueAt, completedAt: task.completedAt,
            isPlannedToday: plannedToday.contains(task.id),
            category: categories.first { $0.id == task.categoryId }?.name ?? "",
            statusIsDone: statusIsDone,
            prepared: task.fmPrepRequests?.filter { $0.status == "done" }.count ?? 0,
            subs: task.fmTaskSteps.sorted { $0.position < $1.position }
                .map { SubTask(id: $0.id, title: $0.title, minutes: $0.minutes, done: $0.doneAt != nil || statusIsDone) })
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
    /// 予定・25分の集中・長めの休憩・就寝を、時刻の順に 1 本に並べる。同じタスクの集中が続くときは 1 行にまとめる。
    static func slots(plan: DayPlanDTO, taskTitles: [UUID: String], now: Date, calendar: Calendar = .current) -> [Slot] {
        struct Entry {
            var start: Date
            var end: Date
            var kind: SlotKind
            var name: String
            var taskID: UUID?
        }
        var entries = plan.events.map { Entry(start: $0.start, end: $0.end, kind: .fixed, name: $0.title.isEmpty ? "予定" : $0.title) }
        for block in plan.blocks {
            if block.kind == "focus" {
                let name = block.taskId.flatMap { taskTitles[$0] } ?? block.title
                entries.append(Entry(start: block.startDate, end: block.endDate, kind: .task, name: name, taskID: block.taskId))
            } else if block.endDate.timeIntervalSince(block.startDate) >= 10 * 60 {
                entries.append(Entry(start: block.startDate, end: block.endDate, kind: .rest, name: "休憩"))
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
        merged.append(Entry(start: plan.bedtimeAt, end: plan.bedtimeAt, kind: .sleep, name: "就寝"))
        return merged.map { entry in
            let parts = calendar.dateComponents([.hour, .minute], from: entry.start)
            let state: SlotState = entry.kind != .sleep && entry.end <= now ? .past : entry.start <= now && now < entry.end ? .current : .upcoming
            return Slot(time: String(format: "%d:%02d", parts.hour ?? 0, parts.minute ?? 0), kind: entry.kind, name: entry.name, state: state)
        }
    }
}
