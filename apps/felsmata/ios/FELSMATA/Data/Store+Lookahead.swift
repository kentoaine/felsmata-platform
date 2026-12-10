import Foundation

/// 今日の入力に足す「負荷を抑える印」と「数日先の空き」。計画日ごとに端末で組み立て、サーバーには送るだけで保存しない。
struct Lookahead {
    var day = ""
    var easeToday = false
    var future: FutureInput?
}

extension Store {
    /// 寝不足・月経の傾向・数日先の予定を読み直す。周期の日付はこの関数の中だけで使い、どこにも残さない。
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
        let ease = EaseSignal.easeToday(shortSleep: EaseSignal.isShortSleep(metrics: metrics, day: day),
                                        cycleEnabled: CycleSettings.isEnabled, tendency: CycleSettings.tendency, cycle: cycle)
        let window = FutureBusy.window(now: now)
        let events = sources.events(window.lowerBound, window.upperBound)
        lookahead = Lookahead(day: day, easeToday: ease, future: FutureBusy.input(calendarEvents: events, blocks: lifeBlocks, now: now))
    }

    /// 起動直後の着信などで今日の分が未計算なら、通話の本文を組む前に読み直す。
    func ensureLookahead(now: Date) async {
        if lookahead.day != Timestamp.day(now) { await refreshLookahead(now: now) }
    }
}
