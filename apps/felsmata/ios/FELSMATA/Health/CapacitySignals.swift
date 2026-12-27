import Foundation

struct CapacitySignals: Encodable, Equatable {
    static let notice: String = {
        guard let text = Bundle.main.object(forInfoDictionaryKey: "FELSMATACapacityNotice") as? String,
              !text.isEmpty, !text.contains("$("),
              let usage = Bundle.main.object(forInfoDictionaryKey: "NSHealthShareUsageDescription") as? String,
              usage.contains(text) else { return "" }
        return text
    }()
    static var enabled: Bool { !notice.isEmpty }

    struct Sleep: Encodable, Equatable {
        let lastNight: Int?
        let debt: Int?
        let regularity: Int?
        let nights: Int
    }

    struct Recovery: Encodable, Equatable {
        let hrv: Int?
        let restingHeartRate: Int?
        let days: Int
    }

    struct Subjective: Encodable, Equatable {
        enum Level: String, Encodable { case good, usual, tired, exhausted }
        let level: Level
        let at: Date
    }

    let version = 1
    let sleep: Sleep?
    let recovery: Recovery?
    let subjective: Subjective?
    let ease: Bool?

    init(metrics: [DailyMetrics], now: Date, replies: DayReplies.Today, easeSleep: Bool) {
        let day = Timestamp.planDay(now)
        let history = Self.history(metrics, through: day)
        sleep = Self.sleep(history, at: now, ease: easeSleep)
        recovery = Self.recovery(history)
        if replies.day == day, let feeling = replies.feeling, let at = replies.feelingAt ?? feeling.tiredAt,
           at <= now, Timestamp.planDay(at) == day {
            subjective = Subjective(level: feeling.level, at: at)
        } else {
            subjective = nil
        }
        ease = replies.day == day && (replies.lighterUntil.map { $0 > now } ?? false) ? true : nil
    }

    private static func score(_ points: Double) -> Int {
        Int((min(100, max(0, points)) / 10).rounded()) * 10
    }

    private static func history(_ metrics: [DailyMetrics], through day: String) -> [Int: DailyMetrics] {
        guard let today = EaseSignal.dayIndex(day) else { return [:] }
        let oldest = EaseSignal.dayString(today - 60)
        var rows: [Int: DailyMetrics] = [:]
        for row in metrics where row.day >= oldest && row.day <= day {
            guard let index = EaseSignal.dayIndex(row.day), (0...60).contains(today - index) else { continue }
            rows[today - index] = row
        }
        return rows
    }

    private static func sleep(_ history: [Int: DailyMetrics], at now: Date, ease: Bool) -> Sleep? {
        guard let today = history[0] else { return nil }
        func night(_ daysAgo: Int) -> DailyMetrics? {
            guard let row = history[daysAgo], row.sleepSource == today.sleepSource,
                  let minutes = row.validSleepMinutes, minutes <= 1440,
                  row.sleepEnd.map({ $0 <= now }) ?? true else { return nil }
            return row
        }
        let prior = (1...28).compactMap(night)
        let recent = (0...6).compactMap(night).compactMap(\.validSleepMinutes)
        guard !recent.isEmpty else { return nil }
        let median = prior.count >= 7 ? EaseSignal.median(prior.compactMap(\.validSleepMinutes)) : nil
        let need = min(540, max(420, median ?? 450))
        let last = night(0)
        let lastNight = last?.validSleepMinutes.map { minutes in
            let points = score(60 - 20 * (need - minutes) / 60)
            return ease ? min(points, 40) : points
        }
        let debt = recent.reduce(0) { $0 + max(0, need - $1) }
        let midpoints = prior.compactMap(ConditionEstimator.midpointMinutes)
        var regularity: Int?
        if let last, let midpoint = ConditionEstimator.midpointMinutes(last),
           midpoints.count >= ConditionEstimator.minimumSleepNights, let usual = EaseSignal.median(midpoints) {
            let delta = abs(midpoint - usual)
            regularity = score(60 - 10 * min(delta, 1440 - delta) / 60)
        }
        return Sleep(lastNight: lastNight, debt: score(60 - 5 * debt / 60), regularity: regularity, nights: prior.count)
    }

    private static func recovery(_ history: [Int: DailyMetrics]) -> Recovery? {
        guard let today = history[0] else { return nil }
        func axis(source: KeyPath<DailyMetrics, String?>, floor: Double, direction: Double,
                  measurement: (DailyMetrics) -> Double?) -> (points: Int, days: Int)? {
            func value(_ daysAgo: Int) -> Double? {
                guard let row = history[daysAgo], row[keyPath: source] == today[keyPath: source] else { return nil }
                return measurement(row)
            }
            let recent = (0...6).compactMap(value)
            let baseline = (1...60).compactMap(value)
            guard recent.count >= 3, baseline.count >= 28,
                  let z = ConditionEstimator.zScore(ConditionEstimator.mean(recent), baseline, floor: floor),
                  z.isFinite else { return nil }
            return (score(60 + direction * 15 * z), baseline.count)
        }
        let hrv = axis(source: \.hrvSource, floor: ConditionEstimator.logHRVFloor, direction: 1) { $0.validHRV.map(log) }
        let heart = axis(source: \.restingHeartRateSource, floor: 1, direction: -1) { $0.validHeartRate }
        guard let days = [hrv?.days, heart?.days].compactMap({ $0 }).min() else { return nil }
        return Recovery(hrv: hrv?.points, restingHeartRate: heart?.points, days: days)
    }
}

extension DayReplies.Feeling {
    var level: CapacitySignals.Subjective.Level {
        switch self {
        case .good: .good
        case .usual: .usual
        case .tired: .tired
        case .exhausted: .exhausted
        }
    }
}
