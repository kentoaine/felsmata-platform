import Foundation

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
