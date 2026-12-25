import SwiftUI

enum AppTab: Hashable {
    case home, tasks
}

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

struct InboxItem: Identifiable, Equatable {
    let id: UUID
    var title: String
    var symbol: String
    var origin: InboxOrigin?
}

struct InboxOrigin: Equatable {
    let symbol: String
    let kindName: String
    let label: String
    let excerpt: String?
    let link: URL?

    init?(_ origin: TaskDTO.Origin?) {
        guard let origin, let kind = origin.kind,
              let label = origin.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty else { return nil }
        (symbol, kindName) = switch kind {
        case "mail": ("envelope", "メール")
        case "chat": ("bubble.left", "チャット")
        case "calendar": ("calendar", "予定")
        case "document": ("doc.text", "文書")
        default: ("link", "その他")
        }
        self.label = label
        let text = origin.excerpt?.trimmingCharacters(in: .whitespacesAndNewlines)
        excerpt = text?.isEmpty == false ? text : nil
        link = origin.url.flatMap(URL.secureWebPage)
    }
}

extension URL {
    /// 開いてよい外部のページだけを通す。
    static func secureWebPage(_ value: String) -> URL? {
        guard let url = URL(string: value, encodingInvalidCharacters: false),
              url.scheme?.lowercased() == "https", let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, let decoded = value.removingPercentEncoding,
              decoded.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        return url
    }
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
    var agreedTime: String?
    var target: FocusTarget?
    var place: PlanBlock.Location?

    var isAgreed: Bool { agreedTime != nil }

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
            && lhs.state == rhs.state && lhs.agreedTime == rhs.agreedTime && lhs.target == rhs.target
            && lhs.place == rhs.place
    }
}

struct FocusTarget: Codable, Identifiable, Equatable {
    let taskID: UUID
    let nodeID: UUID
    var id: UUID { nodeID }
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
                         origin: InboxOrigin(task.origin))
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
            var block: PlanBlock?
            var agreedAt: Date?
        }
        let day = dayRange(containing: now, calendar: calendar)
        let displayEvents = sentSchedule?.displayEvents(plan.events, currentBlocks: lifeBlocks) ?? plan.events
        var entries = events(displayEvents, in: day).map {
            Entry(start: $0.start, end: $0.end, kind: .fixed, name: $0.title.isEmpty ? "予定" : $0.title)
        }
        let tasksByID = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        var seen = Set<UUID>()
        for block in plan.blocks.sorted(by: { $0.start < $1.start }) {
            let task = block.taskId.flatMap { tasksByID[$0] }
            let first = block.kind == "focus" && (block.taskId.map { seen.insert($0).inserted } ?? false)

            let overnight = block.kind == "focus" && block.stepId != nil && block.startDate >= day.upperBound
                && Timestamp.planDay(now) == plan.date && Timestamp.planDay(block.startDate) == plan.date
            let visible = overnight ? day.lowerBound..<max(day.upperBound, block.endDate) : day
            guard let span = clipped(start: block.startDate, end: block.endDate, to: visible) else { continue }
            if block.kind == "focus" {
                guard task?.status != "done" else { continue }
                let agreed = task?.plannedAt.flatMap { first && Timestamp.planDay($0) == plan.date ? $0 : nil }
                var name = block.title
                if let nodes = task?.fmTaskNodes, let id = block.stepId {
                    guard let action = TaskTree(nodes).actions.first(where: { $0.id == id && !$0.done }) else { continue }
                    name = action.title
                }
                entries.append(Entry(start: span.lowerBound, end: span.upperBound, kind: .task,
                                     name: name, block: block, agreedAt: agreed))
            } else if span.upperBound.timeIntervalSince(span.lowerBound) >= 10 * 60 {
                entries.append(Entry(start: span.lowerBound, end: span.upperBound, kind: .rest, name: "休憩"))
            }
        }
        entries.sort { $0.start < $1.start }
        if plan.bedtimeAt >= day.lowerBound {
            entries.append(Entry(start: plan.bedtimeAt, end: plan.bedtimeAt, kind: .sleep, name: "就寝"))
        }
        func time(_ date: Date) -> String {
            let parts = calendar.dateComponents([.hour, .minute], from: date)
            return String(format: "%d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        }
        return entries.map { entry in
            let state: SlotState = entry.kind != .sleep && entry.end <= now ? .past : entry.start <= now && now < entry.end ? .current : .upcoming
            var target: FocusTarget?
            if let taskID = entry.block?.taskId, let nodeID = entry.block?.stepId, tasksByID[taskID]?.fmTaskNodes != nil {
                target = FocusTarget(taskID: taskID, nodeID: nodeID)
            }
            let nextDay = entry.kind == .task && entry.start >= day.upperBound
            var place = entry.block?.where
            if let block = entry.block, let current = sentSchedule?.currentPlace, current.matches(block) {
                place?.name = current.name
            }
            return Slot(time: (nextDay ? "翌" : "") + time(entry.start), kind: entry.kind, name: entry.name, state: state,
                        agreedTime: entry.agreedAt.map { ($0 >= day.upperBound ? "翌" : "") + time($0) }, target: target,
                        place: place)
        }
    }

    static func shouldReplaceTimeline(with slots: [Slot], planDate: String, now: Date, calendar: Calendar = Timestamp.planCalendar) -> Bool {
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
