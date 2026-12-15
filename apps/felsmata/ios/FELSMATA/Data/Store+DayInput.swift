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
        let schedule = LifeBlockSchedule.plan(calendarEvents: events, blocks: lifeBlocks, now: now, readEvents: sources.events)
        var input = DayInput(now: now, events: schedule.events, offerRest: Self.offerRest(metrics, now: now), routine: lifeRoutine)
        if lookahead.day == Timestamp.day(now) { input.easeToday = lookahead.easeToday ? true : nil }
        if lookahead.planDay == Timestamp.planDay(now) { input.future = lookahead.future }
        return (input, schedule)
    }

    func callStartInput(kind: CallKind, now: Date = .now) -> CallStartInput {
        let (day, schedule) = planRequestBody(now: now)
        let query = [nowTask?.title, nextEvent?.title, "最近の気がかり 予定 睡眠"].compactMap { $0 }.joined(separator: " ")
        let memories = ((try? memory.search(query)) ?? []).map { $0.clipped(toUTF16: 300) }
        let calendar = Timestamp.planCalendar
        let taskOnly = Set(lifeBlocks.filter { $0.blocksTasks && !$0.blocksCalls }.map(\.id))
        let spans = schedule.localBlocks.compactMap { span -> String? in
            guard taskOnly.contains(span.blockID), span.end > now else { return nil }
            if case .once = span.schedule { return nil }
            let start = max(span.start, now)
            let minutes = ClockTime.minutes(start, calendar: calendar)
            let next = calendar.isDate(start, inSameDayAs: now) ? "" : "翌"
            let duration = Int((span.end.timeIntervalSince(start) / 60).rounded(.up))
            return "\(next)\(ClockTime.text(minutes: minutes))から\(duration)分"
        }
        let rules = stride(from: 0, to: spans.count, by: 10).map { offset in
            "作業を置かない時間 " + spans.dropFirst(offset).prefix(10).joined(separator: "、")
        }
        return CallStartInput(kind: kind, day: day, localMemories: rules + memories)
    }

    func dayInput(now: Date = .now) -> DayInput {
        planRequestBody(now: now).input
    }
}
