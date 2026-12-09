import EventKit
import Foundation

/// iPhone のカレンダー（Google カレンダーを iPhone に追加していれば、それも含む）から予定の時間帯を読む。
struct CalendarReader {
    private let store = EKEventStore()

    static var isAuthorized: Bool { EKEventStore.authorizationStatus(for: .event) == .fullAccess }

    func requestAccess() async -> Bool {
        (try? await store.requestFullAccessToEvents()) ?? false
    }

    func events(from start: Date, to end: Date) -> [BusyInterval] {
        guard Self.isAuthorized else { return [] }
        return store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil))
            .filter { event in
                !event.isAllDay && event.availability != .free && event.status != .canceled
                    && event.attendees?.first(where: \.isCurrentUser)?.participantStatus != .declined
            }
            .map { BusyInterval(start: $0.startDate, end: $0.endDate, title: String(($0.title ?? "").prefix(80))) }
            .sorted { $0.start < $1.start }
    }
}

struct ScheduleLoad: Equatable {
    static let joinedGapMinutes = 15.0

    var fixedMinutes: Double
    var freeMinutes: Double
    var longestFreeMinutes: Double
    var eventCount: Int
    /// `lateFrom`（21時）より後まで続く予定の数。
    var lateEventCount: Int
    /// 15分未満の隙間をつないだときの、続けて埋まっている最長の長さ。
    var longestBusyMinutes: Double

    /// 起きている時間帯のうち、予定で埋まっている長さと、空きの長さ。
    static func measure(events: [BusyInterval], awakeFrom: Date, awakeTo: Date, lateFrom: Date) -> ScheduleLoad {
        let window = max(0, awakeTo.timeIntervalSince(awakeFrom) / 60)
        var fixed = 0.0
        var longest = 0.0
        var cursor = awakeFrom
        var runStart: Date?
        var longestRun = 0.0
        let inside = events.filter { $0.end > awakeFrom && $0.start < awakeTo }.sorted { $0.start < $1.start }
        for event in inside {
            let start = max(event.start, cursor)
            let end = min(event.end, awakeTo)
            longest = max(longest, max(event.start, awakeFrom).timeIntervalSince(cursor) / 60)
            let clippedStart = max(event.start, awakeFrom)
            if runStart == nil || clippedStart.timeIntervalSince(cursor) / 60 >= joinedGapMinutes { runStart = clippedStart }
            if end > start {
                fixed += end.timeIntervalSince(start) / 60
                cursor = end
            }
            longestRun = max(longestRun, cursor.timeIntervalSince(runStart ?? cursor) / 60)
        }
        longest = max(longest, awakeTo.timeIntervalSince(cursor) / 60)
        return ScheduleLoad(fixedMinutes: fixed, freeMinutes: max(0, window - fixed), longestFreeMinutes: max(0, longest),
                            eventCount: inside.count, lateEventCount: inside.filter { $0.end > lateFrom }.count,
                            longestBusyMinutes: longestRun)
    }
}
