import Foundation

/// 計画と通話の開始に送る「今日の入力」を端末の状態から組み立てる。
extension Store {
    static func offerRest(_ metrics: [DailyMetrics], now: Date) -> Bool {
        let day = Timestamp.planDay(now)
        guard let row = metrics.last(where: { $0.day == day }), let start = row.sleepStart, let end = row.sleepEnd,
              Timestamp.day(end, calendar: Timestamp.planCalendar) == day, start < end, end <= now,
              now.timeIntervalSince(end) <= 86_400, end.timeIntervalSince(start) <= 86_400 else { return false }
        let duration = end.timeIntervalSince(start) / 60
        let asleep = row.sleepMinutes?.rounded(.down) ?? duration
        guard (0...duration.rounded()).contains(asleep) else { return false }
        return (Self.sleepNeedMinutes - asleep).rounded() >= 60
    }

    func planRequestBody(now: Date) -> (input: DayInput, schedule: LifeBlockSchedule.Plan) {
        let schedule = LifeBlockSchedule.plan(calendarEvents: events, blocks: lifeBlocks, now: now)
        var input = DayInput(now: now, events: schedule.events, offerRest: Self.offerRest(metrics, now: now), routine: lifeRoutine)
        if lookahead.day == Timestamp.day(now) {
            input.easeToday = lookahead.easeToday ? true : nil
            input.future = lookahead.future
        }
        return (input, schedule)
    }

    func dayInput(now: Date = .now) -> DayInput {
        planRequestBody(now: now).input
    }
}
