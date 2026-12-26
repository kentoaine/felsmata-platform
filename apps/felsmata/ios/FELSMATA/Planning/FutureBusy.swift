import Foundation

/// 数日先の埋まっている時間帯。題名は持たず、時刻だけを送る。
struct FutureBusyInterval: Codable, Equatable {
    var start: Date
    var end: Date
    var noTaskOnly: Bool?
}

/// 締切から逆算するために使う、明日から6週間分の時間帯。
enum FutureBusy {
    static let days = 6 * 7
    static let maxIntervals = 500

    /// 計画日(4時区切り)の翌日の4時から、`days` 日先の日の終わりまで。
    static func window(now: Date) -> Range<Date> {
        guard let start = LifeBlockSchedule.planWindow(now: now)?.upperBound else { return now..<now }
        let end = Timestamp.planCalendar.date(byAdding: .day, value: days, to: start) ?? start
        return start..<end
    }

    static func input(calendarEvents: [BusyInterval], blocks: [LifeBlock], now: Date) -> FutureInput {
        let window = window(now: now)
        let events = calendarEvents.filter { $0.end > $0.start && $0.end > window.lowerBound && $0.start < window.upperBound }
            .map { FutureBusyInterval(start: max($0.start, window.lowerBound), end: min($0.end, window.upperBound)) }
        let living = LifeBlockSchedule.occurrences(of: blocks.filter(\.blocksTasks), in: window, calendarEvents: calendarEvents)
            .map { FutureBusyInterval(start: $0.start, end: $0.end, noTaskOnly: true) }
        let busy = events + living
        let ordered = busy.count > maxIntervals ? busy.sorted { $0.start < $1.start } : busy
        var end = window.upperBound
        if ordered.count > maxIntervals {
            // 欠けた日を「空いている」と見なさない。予定と生活ブロックの両方が揃う日まで使う。
            let firstMissing = ordered[maxIntervals].start
            end = LifeBlockSchedule.planWindow(now: firstMissing)?.lowerBound ?? window.lowerBound
        }
        return FutureInput(through: Timestamp.planDay(end.addingTimeInterval(-1)),
                           busy: ordered.prefix(maxIntervals).compactMap { interval in
                               guard interval.start < end else { return nil }
                               return FutureBusyInterval(start: interval.start, end: min(interval.end, end),
                                                         noTaskOnly: interval.noTaskOnly)
                           })
    }
}
