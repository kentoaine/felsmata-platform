import Foundation

/// 今日の負荷を抑える印と、6週間分の予定の時間帯。計画日ごとに端末で組み立てる。
struct Lookahead {
    var day = ""
    var easeToday = false
    var planDay = ""
    var future: FutureInput?
}

extension Store {
    /// 月経の傾向と先の予定を読み直す。周期の日付はこの関数の中だけで使い、どこにも残さない。
    func refreshLookahead(now: Date) async {
        let calendar = Calendar.current
        let day = Timestamp.day(now, calendar: calendar)
        var cycle = CycleDay.none
        if CycleSettings.isEnabled {
            let starts = await sources.cycleStarts(now)
            let scores = Dictionary(metrics.compactMap { row in row.score.map { (row.day, $0) } }) { first, _ in first }
            CycleSettings.tendency = EaseSignal.hasTendency(starts: starts, scores: scores, today: day)
            cycle = EaseSignal.cycleDay(starts: starts, today: day)
        }
        lookahead.day = day
        lookahead.easeToday = EaseSignal.easeToday(cycleEnabled: CycleSettings.isEnabled, tendency: CycleSettings.tendency, cycle: cycle)
        refreshFutureBusy(now: now)
    }

    func refreshFutureBusy(now: Date) {
        let range = LifeBlockSchedule.eventRange(for: FutureBusy.window(now: now), blocks: lifeBlocks)
        let available = sources.calendarAvailable()
        let events = available ? sources.events(range.lowerBound, range.upperBound) : []
        let checked = available && sources.calendarAvailable()
        lookahead.planDay = Timestamp.planDay(now)
        lookahead.future = FutureBusy.input(calendarEvents: checked ? events : [], blocks: lifeBlocks, now: now)
        lookahead.future?.calendarChecked = checked
    }

    /// 起動直後の着信などで今日の分が未計算なら、通話の本文を組む前に読み直す。
    func ensureLookahead(now: Date) async {
        if lookahead.day != Timestamp.day(now) { await refreshLookahead(now: now) }
        else if lookahead.planDay != Timestamp.planDay(now) || lookahead.future?.calendarChecked != sources.calendarAvailable() {
            refreshFutureBusy(now: now)
        }
    }
}
