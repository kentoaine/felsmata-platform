import Foundation

enum SlotKind {
    case fixed, task, rest, sleep
}

struct Slot: Identifiable, Equatable {
    let id = UUID()
    var time: String
    var kind: SlotKind
    var name: String
    var span: Range<Date>
    var agreedTime: String?
    var target: FocusTarget?
    var place: PlanBlock.Location?

    var isAgreed: Bool { agreedTime != nil }

    func represents(_ piece: DayDecision.Piece) -> Bool {
        target == piece.target && span.lowerBound == piece.startDate
    }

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
            && lhs.span == rhs.span && lhs.agreedTime == rhs.agreedTime && lhs.target == rhs.target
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

    static func highlightedIndex(in slots: [Slot], for card: NowCard, at now: Date) -> Int? {
        let selected = slots.firstIndex { slot in
            switch card {
            case .start(let piece), .wait(let piece): slot.represents(piece)
            case .rest(let until): slot.kind == .rest && slot.span.upperBound == until
            case .windDown: slot.kind == .sleep
            case .clear, .missedApproval, .failed, .loading: false
            }
        }
        return selected ?? slots.firstIndex { $0.span.contains(now) }
            ?? slots.firstIndex { $0.span.lowerBound >= now }
    }

    static func slots(plan: DayPlanDTO, tasks: [TaskDTO], now: Date, calendar: Calendar = .current,
                      sentSchedule: LifeBlockSchedule.Plan? = nil, lifeBlocks: [LifeBlock] = []) -> [Slot] {
        let day = dayRange(containing: now, calendar: calendar)
        func time(_ date: Date) -> String {
            let parts = calendar.dateComponents([.hour, .minute], from: date)
            return String(format: "%d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        }
        func taskTime(_ date: Date) -> String {
            (date >= day.upperBound ? "翌" : "") + time(date)
        }
        let displayEvents = sentSchedule?.displayEvents(plan.events, currentBlocks: lifeBlocks) ?? plan.events
        var slots = events(displayEvents, in: day).map {
            Slot(time: time($0.start), kind: .fixed, name: $0.title.isEmpty ? "予定" : $0.title, span: $0.start..<$0.end)
        }
        let tasksByID = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        var seen = Set<UUID>()
        for block in plan.blocks.sorted(by: { $0.start < $1.start }) {
            let task = block.taskId.flatMap { tasksByID[$0] }
            let first = block.kind == "focus" && (block.taskId.map { seen.insert($0).inserted } ?? false)

            let overnight = block.kind == "focus" && block.stepId != nil && block.startDate >= day.upperBound
                && Timestamp.planDay(now) == plan.date && Timestamp.planDay(block.startDate) == plan.date
            let visible = overnight ? day.lowerBound..<max(day.upperBound, block.endDate) : day
            guard let visibleSpan = clipped(start: block.startDate, end: block.endDate, to: visible) else { continue }
            let plannedSpan = block.startDate..<block.endDate
            if block.kind == "focus" {
                guard task?.status != "done" else { continue }
                let agreed = task?.plannedAt.flatMap { first && Timestamp.planDay($0) == plan.date ? $0 : nil }
                var name = block.title
                var target: FocusTarget?
                if let task, let nodes = task.fmTaskNodes, let id = block.stepId {
                    guard let action = TaskTree(nodes).actions.first(where: { $0.id == id && !$0.done }) else { continue }
                    name = action.title
                    target = FocusTarget(taskID: task.id, nodeID: id)
                }
                var place = block.where
                if let current = sentSchedule?.currentPlace, current.matches(block) {
                    place?.name = current.name
                }
                slots.append(Slot(time: taskTime(visibleSpan.lowerBound), kind: .task, name: name, span: plannedSpan,
                                  agreedTime: agreed.map(taskTime), target: target, place: place))
            } else if visibleSpan.upperBound.timeIntervalSince(visibleSpan.lowerBound) >= 10 * 60 {
                slots.append(Slot(time: time(visibleSpan.lowerBound), kind: .rest, name: "休憩", span: plannedSpan))
            }
        }
        if plan.bedtimeAt >= day.lowerBound {
            slots.append(Slot(time: time(plan.bedtimeAt), kind: .sleep, name: "就寝", span: plan.bedtimeAt..<plan.bedtimeAt))
        }
        return slots.sorted { $0.span.lowerBound < $1.span.lowerBound }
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
