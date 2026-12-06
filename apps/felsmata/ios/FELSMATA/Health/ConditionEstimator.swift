import Foundation

struct ConditionEstimate: Equatable {
    var score: Int
    var level: String
    var sleepScore: Int?
    var recoveryScore: Int?
    var scheduleScore: Int?
}

/// 今日の余裕の目安を、本人のふだんの値と比べて出す。診断ではない。
///
/// - 睡眠: 必要時間に対する長さ、直近の不足の積み重ね（Van Dongen ら 2003）、
///   眠る時間帯のそろい方（Phillips ら 2017）を合わせる。
/// - 回復: HRV の対数と安静時心拍を、本人の過去 4 週間の平均と比べる（Plews ら 2013）。
/// - 予定: 起きている時間のうち、動かせない予定が占める割合と、まとまった空きの長さ。
enum ConditionEstimator {
    static let baselineDays = 28
    static let minimumBaseline = 7

    static func estimate(today: DailyMetrics, history: [DailyMetrics], sleepNeedMinutes: Double) -> ConditionEstimate? {
        let sleep = sleepScore(today: today, history: history, needMinutes: sleepNeedMinutes)
        let recovery = recoveryScore(today: today, history: history)
        let schedule = scheduleScore(today)
        let parts: [(Int?, Double)] = [(sleep, 0.45), (recovery, 0.30), (schedule, 0.25)]
        let available = parts.compactMap { part in part.0.map { (Double($0), part.1) } }
        guard !available.isEmpty else { return nil }
        let total = available.reduce(0) { $0 + $1.0 * $1.1 } / available.reduce(0) { $0 + $1.1 }
        let score = Int(total.rounded())
        return ConditionEstimate(score: score, level: level(score: score, pastScores: history.suffix(baselineDays).compactMap(\.score)),
                                 sleepScore: sleep, recoveryScore: recovery, scheduleScore: schedule)
    }

    static func sleepScore(today: DailyMetrics, history: [DailyMetrics], needMinutes: Double) -> Int? {
        guard let slept = today.sleepMinutes, needMinutes > 0 else { return nil }
        let duration = scale(slept / needMinutes, from: 0.5, to: 1)
        let recent = history.suffix(7).compactMap(\.sleepMinutes)
        let debt: Double? = recent.isEmpty ? nil
            : 1 - scale(recent.reduce(0) { $0 + max(0, needMinutes - $1) } / Double(recent.count), from: 0, to: 120)
        let midpoints = (history.suffix(6) + [today]).compactMap(midpointMinutes)
        let regularity: Double? = midpoints.count < 4 ? nil : 1 - scale(deviation(midpoints), from: 30, to: 120)
        let parts: [(Double?, Double)] = [(duration, 0.5), (debt, 0.25), (regularity, 0.25)]
        let available = parts.compactMap { part in part.0.map { ($0, part.1) } }
        return Int((100 * available.reduce(0) { $0 + $1.0 * $1.1 } / available.reduce(0) { $0 + $1.1 }).rounded())
    }

    static func recoveryScore(today: DailyMetrics, history: [DailyMetrics]) -> Int? {
        let past = history.suffix(baselineDays)
        let hrv = zScore(today.hrv.map(log), past.compactMap { $0.hrv.map(log) }, floor: 0.05)
        let heart = zScore(today.restingHeartRate, past.compactMap(\.restingHeartRate), floor: 1)
        let combined: Double
        switch (hrv, heart) {
        case let (hrv?, heart?): combined = 0.6 * hrv - 0.4 * heart
        case let (hrv?, nil): combined = hrv
        case let (nil, heart?): combined = -heart
        case (nil, nil): return nil
        }
        return Int(min(100, max(0, 70 + 15 * combined)).rounded())
    }

    static func scheduleScore(_ today: DailyMetrics) -> Int? {
        guard let fixed = today.fixedMinutes, let longest = today.longestFreeMinutes else { return nil }
        let awakeMinutes = 16.0 * 60
        var score = 100 - 70 * scale(fixed / awakeMinutes, from: 0.2, to: 0.7)
        if longest < 60 { score -= 15 }
        if longest < 30 { score -= 15 }
        return Int(max(0, score).rounded())
    }

    static func level(score: Int, pastScores: [Int]) -> String {
        guard pastScores.count >= minimumBaseline else {
            return score < 55 ? "low" : score >= 75 ? "good" : "steady"
        }
        let values = pastScores.map(Double.init)
        let mean = values.reduce(0, +) / Double(values.count)
        let spread = max(5, deviation(values))
        if Double(score) <= mean - 0.75 * spread || score < 45 { return "low" }
        if Double(score) >= mean + 0.5 * spread && score >= 65 { return "good" }
        return "steady"
    }

    /// 正午を起点にした、眠りの中間の時刻（分）。日付をまたいでも連続した値になる。
    private static func midpointMinutes(_ day: DailyMetrics) -> Double? {
        guard let start = day.sleepStart, let end = day.sleepEnd, end > start else { return nil }
        let midpoint = start.addingTimeInterval(end.timeIntervalSince(start) / 2)
        let calendar = Calendar.current
        let parts = calendar.dateComponents([.hour, .minute], from: midpoint)
        let minutes = Double((parts.hour ?? 0) * 60 + (parts.minute ?? 0))
        return minutes < 720 ? minutes + 1440 : minutes
    }

    private static func zScore(_ value: Double?, _ past: [Double], floor: Double) -> Double? {
        guard let value, past.count >= minimumBaseline else { return nil }
        let mean = past.reduce(0, +) / Double(past.count)
        return (value - mean) / max(floor, deviation(past))
    }

    private static func deviation(_ values: [Double]) -> Double {
        guard !values.isEmpty else { return 0 }
        let mean = values.reduce(0, +) / Double(values.count)
        return (values.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(values.count)).squareRoot()
    }

    private static func scale(_ value: Double, from low: Double, to high: Double) -> Double {
        min(1, max(0, (value - low) / (high - low)))
    }
}
