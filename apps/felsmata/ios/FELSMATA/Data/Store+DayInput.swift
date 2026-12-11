import Foundation

/// 計画と通話の開始に送る「今日の入力」を端末の状態から組み立てる。
extension Store {
    func planRequestBody(now: Date) -> (input: DayInput, schedule: LifeBlockSchedule.Plan) {
        let schedule = LifeBlockSchedule.plan(calendarEvents: events, blocks: lifeBlocks, now: now)
        let sleep = metrics.suffix(14).compactMap { row -> SleepNight? in
            guard let start = row.sleepStart, let end = row.sleepEnd else { return nil }
            return SleepNight(date: row.day, start: start, end: end, asleepMinutes: row.sleepMinutes.map { Int($0) })
        }
        var input = DayInput(now: now, events: schedule.events, sleep: sleep, routine: lifeRoutine)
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
