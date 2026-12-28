import SwiftUI

struct TaskItem: Identifiable, Equatable {
    let id: UUID
    var title: String
    var dueAt: Date?
    var plannedAt: Date?
    var completedAt: Date?
    var isPlannedToday: Bool
    var category: String
    var statusIsDone: Bool
    var decomposeFailed = false
    var tree = TaskTree([])
    var questions: [TaskQuestion] = []
    var preparation: Preparation?
    var brief: TaskBrief?

    var nodes: [TaskNode] {
        get { tree.nodes }
        set { tree = TaskTree(newValue) }
    }

    var due: String {
        let timed = dueAt.map { ClockTime.minutes($0) != 23 * 60 + 59 } ?? false
        return TaskMapping.dueText(dueAt, now: .now, includingTime: timed)
    }
    var start: String? { TaskMapping.startText(plannedAt, now: .now) }
    var isDone: Bool { state == .done }
    var actions: [TaskNode] { tree.actions }
    var progress: ActionProgress { tree.progress }
    var doneCount: Int { progress.done }

    func pendingAction(_ id: UUID) -> TaskNode? {
        guard !statusIsDone else { return nil }
        return actions.first { $0.id == id && !$0.done }
    }

    /// 行動に付いた下準備。無ければタスクに付いた物。
    func preparation(for action: UUID) -> Preparation? {
        actions.first { $0.id == action }?.preparation ?? preparation
    }

    mutating func setAction(_ id: UUID, done: Bool, now: Date = .now) {
        guard let index = nodes.firstIndex(where: { $0.id == id && $0.isAction }) else { return }
        nodes[index].doneAt = done ? nodes[index].doneAt ?? now : nil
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

extension CategoryDTO {
    var category: TaskCategory { TaskCategory(serverID: id, name: name, color: Color(hexString: color)) }
}

extension TasksResponse {
    static let completedLimit = 30

    var completedPageIsFull: Bool {
        tasks.filter { $0.status == "done" }.count == Self.completedLimit
    }
}

enum TaskMapping {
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
        var nodes = task.fmTaskNodes ?? []
        let skipped = Set((task.fmTaskPhases ?? []).compactMap { $0.skipped == true ? $0.id : nil })
        for index in nodes.indices {
            if statusIsDone && nodes[index].isAction && !nodes[index].done {
                nodes[index].doneAt = task.completedAt
                nodes[index].completedWithoutDate = task.completedAt == nil
            }
            nodes[index].isSkippedPhase = nodes[index].origin != "user" && skipped.contains(nodes[index].id)
        }
        return TaskItem(
            id: task.id, title: task.title, dueAt: task.dueAt, plannedAt: task.plannedAt, completedAt: task.completedAt,
            isPlannedToday: plannedToday.contains(task.id),
            category: categories.first { $0.id == task.categoryId }?.name ?? "",
            statusIsDone: statusIsDone,
            decomposeFailed: task.decomposeFailed ?? false,
            tree: TaskTree(nodes),
            questions: TaskQuestion.pending(task.fmTaskQuestions),
            preparation: task.preparation,
            brief: task.brief)
    }

    static func inboxItem(_ task: TaskDTO) -> InboxItem? {
        guard task.status == "inbox" else { return nil }
        return InboxItem(id: task.id, title: task.title, symbol: inboxSymbol(source: task.source),
                         origin: InboxOrigin(task.origin), project: task.project, dueAt: task.dueAt)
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
