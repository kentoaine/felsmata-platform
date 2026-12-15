import Foundation

/// 電話に出た・出なかったの記録から、出やすい時間帯と場所を見積もる。記録はこのiPhoneの中にだけある。
struct CallTiming: Equatable {
    struct Stat: Equatable {
        var answered = 0
        var total = 0

        var rate: Double { Double(answered + 1) / Double(total + 2) }
        var isReliablyLow: Bool { total >= 3 && rate < 0.35 }
    }

    private(set) var byHour: [Int: Stat] = [:]
    private(set) var byPlace: [String: Stat] = [:]

    init(outcomes: [CallOutcome] = [], calendar: Calendar = .current) {
        for outcome in outcomes {
            let hour = calendar.component(.hour, from: outcome.at)
            byHour[hour, default: Stat()].total += 1
            if outcome.answered { byHour[hour, default: Stat()].answered += 1 }
            if let place = outcome.place {
                byPlace[place, default: Stat()].total += 1
                if outcome.answered { byPlace[place, default: Stat()].answered += 1 }
            }
        }
    }

    func isLikelyAnswered(at date: Date, calendar: Calendar = .current) -> Bool {
        !(byHour[calendar.component(.hour, from: date)]?.isReliablyLow ?? false)
    }

    func shouldAvoid(place: String?) -> Bool {
        place.flatMap { byPlace[$0] }?.isReliablyLow ?? false
    }

    /// 約 100 m 四方に丸めた場所の名前。
    static func placeKey(latitude: Double, longitude: Double) -> String {
        String(format: "%.3f,%.3f", latitude, longitude)
    }
}

/// `PUT /v1/calls/schedule` の本文。サーバーはこの規則から毎日の朝・夜を置き、予定とその前後を避ける。
/// 予定はタイトルを送らず時間帯だけ。位置と出やすさの記録は送らず、声かけの候補を選ぶのにだけ使う。
struct CallRules: Encodable, Equatable {
    struct Span: Encodable, Equatable {
        var start: Date
        var end: Date
    }

    var timeZone: String
    var morningMinutes: Int?
    var eveningMinutes: Int?
    var bedtimeMinutes: Int
    var busy: [Span]
    var checkinAfter: [Date]

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(timeZone, forKey: .timeZone)
        try container.encode(morningMinutes, forKey: .morningMinutes)
        try container.encode(eveningMinutes, forKey: .eveningMinutes)
        try container.encode(bedtimeMinutes, forKey: .bedtimeMinutes)
        try container.encode(busy, forKey: .busy)
        try container.encode(checkinAfter, forKey: .checkinAfter)
    }

    private enum CodingKeys: String, CodingKey {
        case timeZone, morningMinutes, eveningMinutes, bedtimeMinutes, busy, checkinAfter
    }
}

enum CallPlanner {
    static let busyDays = 7
    static let minimumEventForCheckin: TimeInterval = 30 * 60
    static let maxCheckinCandidates = 12

    /// 今後 7 日の予定の時間帯と、これから 24 時間の声かけの候補（長めの予定が終わる時刻）。
    /// バッファ・朝夜との距離・間隔はサーバーが決める。ここでは出にくい時間帯と場所を外す。
    static func rules(profile: ProfileDTO, events: [BusyInterval], now: Date, timing: CallTiming,
                      currentPlace: String?, calendar: Calendar = .current, lifeBlocks: [LifeBlock] = []) -> CallRules {
        var bedtime = calendar.startOfDay(for: now).addingTimeInterval(TimeInterval(profile.bedtimeMinutes * 60))
        if bedtime <= now { bedtime.addTimeInterval(24 * 3600) }
        let quietUntil = now.addingTimeInterval(timing.shouldAvoid(place: currentPlace) ? 2 * 3600 : -EventEnd.callDelay)
        let horizon = now.addingTimeInterval(24 * 3600)
        let candidates = events
            .filter { $0.end.timeIntervalSince($0.start) >= minimumEventForCheckin }
            .map(\.end)
            .filter { $0 > quietUntil && $0 < bedtime.addingTimeInterval(-3600) && $0 <= horizon
                && timing.isLikelyAnswered(at: $0, calendar: calendar) }
        return CallRules(timeZone: calendar.timeZone.identifier,
                         morningMinutes: profile.morningCallMinutes,
                         eveningMinutes: profile.eveningCallMinutes,
                         bedtimeMinutes: profile.bedtimeMinutes,
                         busy: LifeBlockSchedule.callBusy(calendarEvents: events, blocks: lifeBlocks, now: now),
                         checkinAfter: Array(Set(candidates).sorted().prefix(maxCheckinCandidates)))
    }
}
