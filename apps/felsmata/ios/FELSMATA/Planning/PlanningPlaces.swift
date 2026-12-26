import Foundation

struct PlanningPlaces {
    struct Stay: Encodable, Equatable {
        let start: Date
        let end: Date
        let kind: PlaceKind
    }

    struct Current {
        let stay: Stay
        let name: String

        func matches(_ block: PlanBlock) -> Bool {
            block.where?.kind == stay.kind.rawValue && (stay.start..<stay.end).contains(block.startDate)
        }
    }

    private static let limit = 48
    let calendarWindow: Range<Date>?
    private(set) var stays: [Stay] = []
    private(set) var current: Current?

    init?(now: Date, reading: PlaceReading?, events: [BusyInterval], blocks: [LifeBlock], calendarAvailable: Bool) {
        guard let window = LifeBlockSchedule.planWindow(now: now) else { return nil }
        calendarWindow = calendarAvailable ? window : nil
        let calendar = calendarAvailable ? events : []
        if let label = reading?.current(at: now) {
            let next = calendar.lazy.filter { $0.noTaskOnly != true && $0.start > now && $0.start < $0.end }.map(\.start).min()
            let start = Date(timeIntervalSince1970: now.timeIntervalSince1970.rounded(.down))
            let until = min(next ?? window.upperBound, window.upperBound, start.addingTimeInterval(3 * 3600))
            let end = Date(timeIntervalSince1970: until.timeIntervalSince1970.rounded(.down))
            if start < end {
                let stay = Stay(start: start, end: end, kind: label.kind)
                stays.append(stay)
                if let name = reading?.name { current = Current(stay: stay, name: name) }
            }
        }
        let located = blocks.filter { $0.place != nil }
        let spans = LifeBlockSchedule.occurrences(of: located, in: window, calendarEvents: calendar)
        for span in spans {
            guard stays.count < Self.limit else { break }
            guard let label = located.first(where: { $0.id == span.blockID })?.place else { continue }
            insertUncovered(span, kind: label.kind)
        }
    }

    private mutating func insertUncovered(_ span: LifeBlockSchedule.Occurrence, kind: PlaceKind) {
        var cursor = span.start
        var additions: [Stay] = []
        for reserved in stays where reserved.end > cursor && reserved.start < span.end {
            if reserved.start > cursor {
                additions.append(Stay(start: cursor, end: reserved.start, kind: kind))
            }
            cursor = max(cursor, reserved.end)
            if cursor >= span.end { break }
        }
        if cursor < span.end { additions.append(Stay(start: cursor, end: span.end, kind: kind)) }
        stays.append(contentsOf: additions.prefix(Self.limit - stays.count))
        stays.sort { $0.start < $1.start }
    }
}
