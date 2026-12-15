import Foundation

/// 数日先の埋まっている時間帯。題名は持たず、時刻だけを送る。
struct FutureBusyInterval: Codable, Equatable {
    var start: Date
    var end: Date
    var noTaskOnly: Bool?
}

/// 明日から14日先までの空きを計算するための、予定と生活ブロックの時間帯。
enum FutureBusy {
    static let days = 14
    static let maxIntervals = 500

    /// 計画日(4時区切り)の翌日の4時から、`days` 日先の日の終わりまで。
    static func window(now: Date) -> Range<Date> {
        let calendar = Timestamp.planCalendar
        let midnight = Timestamp.date(day: Timestamp.planDay(now), calendar: calendar) ?? calendar.startOfDay(for: now)
        let start = calendar.date(byAdding: .hour, value: 4 + 24, to: midnight) ?? now
        let end = calendar.date(byAdding: .day, value: days, to: start) ?? start
        return start..<end
    }

    static func input(calendarEvents: [BusyInterval], blocks: [LifeBlock], now: Date) -> FutureInput {
        let window = window(now: now)
        let calendar = Timestamp.planCalendar
        let through = calendar.date(byAdding: .day, value: -1, to: window.upperBound) ?? window.upperBound
        let events = calendarEvents.filter { $0.end > $0.start && $0.end > window.lowerBound && $0.start < window.upperBound }
            .prefix(maxIntervals)
            .map { FutureBusyInterval(start: $0.start, end: $0.end, noTaskOnly: nil) }
        let living = LifeBlockSchedule.occurrences(of: blocks.filter(\.blocksTasks), in: window, calendarEvents: calendarEvents)
            .prefix(maxIntervals - events.count)
            .map { FutureBusyInterval(start: $0.start, end: $0.end, noTaskOnly: true) }
        return FutureInput(through: Timestamp.day(through, calendar: calendar), busy: events + living)
    }
}
