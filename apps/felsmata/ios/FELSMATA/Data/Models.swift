import SwiftUI

enum AppTab: Hashable {
    case home, condition, tasks, call
}

struct SubTask: Identifiable, Equatable {
    let id: UUID
    var title: String
    var minutes: Int
    var done = false
    var phaseId: UUID?
}

struct TaskItem: Identifiable, Equatable {
    let id: UUID
    var title: String
    var goal = ""
    var dueAt: Date?
    var plannedAt: Date?
    var completedAt: Date?
    var isPlannedToday: Bool
    var category: String
    var statusIsDone: Bool
    var decomposeFailed = false
    var subs: [SubTask]
    var phases: [TaskPhase] = []

    var due: String { TaskMapping.dueText(dueAt, now: .now) }
    var start: String? { TaskMapping.startText(plannedAt, now: .now) }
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
    var isAgreed = false

    var symbol: String {
        switch kind {
        case .fixed: "calendar"
        case .task: isAgreed ? "square.fill" : "square.dashed"
        case .rest: "cup.and.saucer"
        case .sleep: "moon"
        }
    }

    var agreementValue: String {
        guard kind == .task else { return "" }
        return isAgreed ? "決まり" : "案"
    }

    static func == (lhs: Slot, rhs: Slot) -> Bool {
        lhs.time == rhs.time && lhs.kind == rhs.kind && lhs.name == rhs.name
            && lhs.state == rhs.state && lhs.isAgreed == rhs.isAgreed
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

    static func dueText(_ due: Date?, now: Date, calendar: Calendar = .current, includingTime: Bool = false) -> String {
        guard let due else { return "いつでも" }
        let time = includingTime ? " " + ClockTime.text(minutes: ClockTime.minutes(due, calendar: calendar)) : ""
        if calendar.isDate(due, inSameDayAs: now) { return "今日" + time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(due, inSameDayAs: tomorrow) { return "明日" + time }
        let parts = calendar.dateComponents([.month, .day], from: due)
        return "\(parts.month ?? 0)/\(parts.day ?? 0)" + time
    }

    /// 合意した開始時刻。過ぎたものは出さない。今日・明日は時刻だけ、それより先は日付も。
    static func startText(_ start: Date?, now: Date, calendar: Calendar = .current) -> String? {
        guard let start, start > now else { return nil }
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: start)
        let time = String(format: "%d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        if calendar.isDate(start, inSameDayAs: now) { return time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(start, inSameDayAs: tomorrow) { return "明日 \(time)" }
        return "\(parts.month ?? 0)/\(parts.day ?? 0) \(time)"
    }

    static func item(_ task: TaskDTO, categories: [CategoryDTO], plannedToday: Set<UUID>) -> TaskItem {
        let statusIsDone = task.status == "done"
        return TaskItem(
            id: task.id, title: task.title, goal: task.goal, dueAt: task.dueAt, plannedAt: task.plannedAt, completedAt: task.completedAt,
            isPlannedToday: plannedToday.contains(task.id),
            category: categories.first { $0.id == task.categoryId }?.name ?? "",
            statusIsDone: statusIsDone,
            decomposeFailed: task.decomposeFailed ?? false,
            subs: task.fmTaskSteps.sorted { $0.position < $1.position }
                .map { SubTask(id: $0.id, title: $0.title, minutes: $0.minutes, done: $0.doneAt != nil || statusIsDone, phaseId: $0.phaseId) },
            phases: (task.fmTaskPhases ?? []).sorted { $0.position < $1.position }
                .map { TaskPhase(id: $0.id, name: $0.title, minutes: $0.minutes, skipped: $0.skipped) })
    }

    static func inboxSymbol(source: String) -> String {
        switch source {
        case "call": "phone"
        case "watch": "mic"
        case "mcp": "sparkles"
        case "import": "tray.and.arrow.down"
        case "team": "person.2"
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
        if start == end { return day.contains(start) ? start..<end : nil }
        let visibleStart = max(start, day.lowerBound)
        let visibleEnd = min(end, day.upperBound)
        return visibleStart < visibleEnd ? visibleStart..<visibleEnd : nil
    }

    static func events(_ events: [BusyInterval], in day: Range<Date>) -> [BusyInterval] {
        events.compactMap { event in
            guard let span = clipped(start: event.start, end: event.end, to: day) else { return nil }
            return BusyInterval(start: span.lowerBound, end: span.upperBound, title: event.title)
        }
    }

    static func nextEvent(in events: [BusyInterval], now: Date) -> BusyInterval? {
        events.first { $0.start > now }
    }

    static func slots(plan: DayPlanDTO, tasks: [TaskDTO], now: Date, calendar: Calendar = .current,
                      sentSchedule: LifeBlockSchedule.Plan? = nil, lifeBlocks: [LifeBlock] = []) -> [Slot] {
        struct Entry {
            var start: Date
            var end: Date
            var kind: SlotKind
            var name: String
            var taskID: UUID?
        }
        let day = dayRange(containing: now, calendar: calendar)
        let displayEvents = sentSchedule?.displayEvents(plan.events, currentBlocks: lifeBlocks) ?? plan.events
        var entries = events(displayEvents, in: day).map {
            Entry(start: $0.start, end: $0.end, kind: .fixed, name: $0.title.isEmpty ? "予定" : $0.title)
        }
        for block in plan.blocks {
            guard let span = clipped(start: block.startDate, end: block.endDate, to: day) else { continue }
            if block.kind == "focus" {
                entries.append(Entry(start: span.lowerBound, end: span.upperBound, kind: .task, name: block.title, taskID: block.taskId))
            } else if span.upperBound.timeIntervalSince(span.lowerBound) >= 10 * 60 {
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
        if plan.bedtimeAt >= day.lowerBound {
            merged.append(Entry(start: plan.bedtimeAt, end: plan.bedtimeAt, kind: .sleep, name: "就寝"))
        }
        let tasksByID = Dictionary(uniqueKeysWithValues: tasks.map { ($0.id, $0) })
        return merged.map { entry in
            let parts = calendar.dateComponents([.hour, .minute], from: entry.start)
            let state: SlotState = entry.kind != .sleep && entry.end <= now ? .past : entry.start <= now && now < entry.end ? .current : .upcoming
            let task = entry.taskID.flatMap { tasksByID[$0] }
            let agreed = task?.plannedAt.map { Timestamp.planDay($0) == plan.date } ?? false
            return Slot(time: String(format: "%d:%02d", parts.hour ?? 0, parts.minute ?? 0), kind: entry.kind,
                        name: task?.title ?? entry.name, state: state, isAgreed: agreed)
        }
    }

    static func shouldReplaceTimeline(with slots: [Slot], planDate: String, now: Date, calendar: Calendar = .current) -> Bool {
        !slots.isEmpty || planDate == Timestamp.day(now, calendar: calendar)
    }
}

extension LifeBlockSchedule.Plan {
    /// 応答は送信順。題も両端も同じカレンダーの予定があっても、後ろに足した帯だけに名前を戻す。
    fileprivate func displayEvents(_ echoed: [BusyInterval], currentBlocks: [LifeBlock]) -> [BusyInterval] {
        let localStart = events.count - localBlocks.count
        return echoed.enumerated().compactMap { index, event in
            let offset = index - localStart
            guard event.title.isEmpty, localBlocks.indices.contains(offset) else { return event }
            let sent = localBlocks[offset]
            guard event.start == sent.start, event.end == sent.end else { return event }
            if case .event = sent.schedule { return nil }
            guard let current = currentBlocks.first(where: { $0.id == sent.blockID }),
                  current.blocksTasks, current.schedule == sent.schedule else { return nil }
            let name = current.name.trimmingCharacters(in: .whitespacesAndNewlines)
            return BusyInterval(start: event.start, end: event.end, title: name.isEmpty ? "置かない時間" : name)
        }
    }
}
