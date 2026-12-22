import Foundation

enum LifeBlockSchedule {
    struct Occurrence: Equatable {
        let blockID: UUID
        let schedule: LifeBlock.Schedule
        let start: Date
        let end: Date
    }

    struct Plan {
        var events: [BusyInterval]
        var localBlocks: [Occurrence]
        var currentPlace: PlanningPlaces.Current?
    }

    private static let maxEvents = 60
    private static let maxBusy = 400

    /// 計画の外にある予定でも、前後の帯だけが計画内に入ることがある。
    static func eventRange(for window: Range<Date>, blocks: [LifeBlock]) -> Range<Date> {
        var first = window.lowerBound, last = window.upperBound
        for block in blocks where block.isValid {
            guard case let .event(rule) = block.schedule else { continue }
            let seconds = TimeInterval(rule.minutes * 60)
            switch rule.direction {
            case .before: last = max(last, window.upperBound.addingTimeInterval(seconds))
            case .after: first = min(first, window.lowerBound.addingTimeInterval(-seconds))
            }
        }
        return first..<last
    }

    static func planWindow(now: Date) -> Range<Date>? {
        let calendar = Timestamp.planCalendar
        guard let midnight = Timestamp.date(day: Timestamp.planDay(now), calendar: calendar),
              let start = calendar.date(byAdding: .hour, value: 4, to: midnight),
              let end = calendar.date(byAdding: .day, value: 1, to: start) else { return nil }
        return start..<end
    }

    static func plan(calendarEvents: [BusyInterval], blocks: [LifeBlock], now: Date,
                     readEvents: ((Date, Date) -> [BusyInterval])? = nil) -> Plan {
        var result = Plan(events: Array(calendarEvents.prefix(maxEvents)), localBlocks: [])
        guard result.events.count < maxEvents, let window = planWindow(now: now) else { return result }
        let range = eventRange(for: window, blocks: blocks)
        let anchors = range == window ? nil : readEvents?(range.lowerBound, range.upperBound)
        let occurrences = occurrences(of: blocks.filter(\.blocksTasks), in: window, calendarEvents: anchors ?? calendarEvents)
        result.localBlocks = Array(occurrences.prefix(maxEvents - result.events.count))
        result.events += result.localBlocks.map { BusyInterval(start: $0.start, end: $0.end, title: "", noTaskOnly: true) }
        return result
    }

    static func callBusy(calendarEvents: [BusyInterval], blocks: [LifeBlock], now: Date) -> (busy: [CallRules.Span], avoidCalls: [CallRules.Span]) {
        let until = now.addingTimeInterval(TimeInterval(CallPlanner.busyDays * 24 * 3600))
        let busy = Array(calendarEvents.lazy
            .filter { $0.end > now && $0.start < until && $0.end > $0.start }
            .prefix(maxBusy)
            .map { CallRules.Span(start: $0.start, end: $0.end) })
        var quiet: [CallRules.Span] = []
        for span in occurrences(of: blocks.filter(\.blocksCalls), in: now..<until) {
            if let last = quiet.last, last.end >= span.start || quiet.count == maxBusy {
                quiet[quiet.count - 1].end = max(last.end, span.end)
            } else {
                quiet.append(CallRules.Span(start: span.start, end: span.end))
            }
        }
        return (busy, quiet)
    }

    static func occurrences(of blocks: [LifeBlock], in window: Range<Date>, calendarEvents: [BusyInterval] = []) -> [Occurrence] {
        let calendar = Timestamp.planCalendar
        let firstDay = calendar.startOfDay(for: window.lowerBound)
        let lastDay = calendar.startOfDay(for: window.upperBound)
        let days = calendar.dateComponents([.day], from: firstDay, to: lastDay).day ?? 0
        // 直前の日に始まり、窓の中まで続く帯も拾う。
        let startDays = (-1...days).compactMap { calendar.date(byAdding: .day, value: $0, to: firstDay) }

        return blocks.filter(\.isValid).flatMap { block -> [Occurrence] in
            func clipped(_ start: Date, _ end: Date) -> Occurrence? {
                // 端末に残す照合用の両端も、API の日時と同じ秒単位にそろえる。
                let lower = Date(timeIntervalSince1970: max(start, window.lowerBound).timeIntervalSince1970.rounded(.down))
                let upper = Date(timeIntervalSince1970: min(end, window.upperBound).timeIntervalSince1970.rounded(.down))
                guard lower < upper else { return nil }
                return Occurrence(blockID: block.id, schedule: block.schedule, start: lower, end: upper)
            }

            switch block.schedule {
            case let .once(start, end):
                return clipped(start, end).map { [$0] } ?? []
            case let .event(rule):
                let seconds = TimeInterval(rule.minutes * 60)
                return calendarEvents.compactMap { event in
                    guard event.noTaskOnly != true, event.start < event.end else { return nil }
                    let time = rule.direction == .before ? event.start : event.end
                    guard rule.matches(time, calendar: calendar) else { return nil }
                    return rule.direction == .before
                        ? clipped(time.addingTimeInterval(-seconds), time)
                        : clipped(time, time.addingTimeInterval(seconds))
                }
            case let .weekly(weekdays, startMinute, endMinute):
                let endOffset = endMinute < startMinute ? endMinute + 24 * 60 : endMinute
                return startDays.compactMap { day in
                    guard weekdays.contains(calendar.component(.weekday, from: day)),
                          let start = calendar.date(byAdding: .minute, value: startMinute, to: day),
                          let end = calendar.date(byAdding: .minute, value: endOffset, to: day) else { return nil }
                    return clipped(start, end)
                }
            }
        }.sorted { $0.start < $1.start }
    }
}
