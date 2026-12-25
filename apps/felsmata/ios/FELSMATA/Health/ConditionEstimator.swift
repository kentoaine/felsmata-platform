import Foundation

struct ConditionEstimate: Equatable {
    var score: Int?
    var level: String?
    var sleep: ConditionAxis
    var recovery: ConditionAxis
    var schedule: ConditionAxis

    var axes: [ConditionAxis] { [sleep, recovery, schedule] }

    var drivers: ConditionDrivers {
        ConditionDrivers(bands: Dictionary(uniqueKeysWithValues: axes.compactMap { axis in axis.band.map { (axis.kind, $0) } }))
    }

    /// 今日の目安を下げて（上げて）いる軸を1行で。どの軸もまだ出ていなければ nil。
    var headline: String? {
        score == nil ? nil : drivers.headline(level: level)
    }
}

/// 今日の余裕の目安を、軸ごとに本人のふだんの値と比べて出す。診断ではない。
///
/// どの軸も「ふだん並みは60点」（ブッチングの余裕スコア v5 と同じ基準）。
/// - 睡眠: ふだん（直近7日の平均。6時間を下限）との差。直近の不足の積み重ね（Van Dongen ら 2003）と、
///   眠る時間帯のそろい方（Phillips ら 2017）で下げる。
/// - 回復: HRV の対数と安静時心拍を、本人の過去 4 週間の平均とばらつきで比べる（Plews ら 2013）。
/// - 予定: 件数・合計時間・21時以降の予定・続けて埋まっている長さ（ブッチングと同じ式）。
/// 比べる日数が足りない軸と、今日の記録がまだない軸は点数を出さず、残りの軸で重みを配り直す。
/// 睡眠も回復も出ない日は、予定だけで余裕を決めず、全体の点数と段階を出さない。
enum ConditionEstimator {
    static let usualScore = 60.0
    static let weights: [ConditionAxis.Kind: Double] = [.sleep: 0.35, .recovery: 0.35, .schedule: 0.30]

    static let sleepBaselineNights = 7
    static let minimumSleepNights = 3
    static let sleepFloorMinutes = 360.0
    static let recoveryBaselineDays = 28
    static let minimumRecoveryDays = 7
    private static let logHRVFloor = 0.05
    static let levelBaselineDays = 28
    static let minimumLevelDays = 7

    static func estimate(today: DailyMetrics, history: [DailyMetrics], sleepNeedMinutes: Double, now: Date? = nil) -> ConditionEstimate {
        let axes = (sleep: sleepAxis(today: today, history: history, needMinutes: sleepNeedMinutes),
                    recovery: recoveryAxis(today: today, history: history, now: now),
                    schedule: scheduleAxis(today))
        let judged = [axes.sleep, axes.recovery, axes.schedule].compactMap { axis in
            axis.score.map { (Double($0), weights[axis.kind] ?? 0) }
        }
        let totalWeight = judged.reduce(0) { $0 + $1.1 }
        guard axes.sleep.score != nil || axes.recovery.score != nil else {
            return ConditionEstimate(score: nil, level: nil, sleep: axes.sleep, recovery: axes.recovery, schedule: axes.schedule)
        }
        let score = clamp(judged.reduce(0) { $0 + $1.0 * $1.1 } / totalWeight)
        let comparable = baseline(history, before: today.day, days: levelBaselineDays).filter { today.hasSameSources(as: $0) }
        return ConditionEstimate(score: score, level: level(score: score, pastScores: comparable.compactMap(\.score)),
                                 sleep: axes.sleep, recovery: axes.recovery, schedule: axes.schedule)
    }

    // MARK: - 睡眠

    static func sleepAxis(today: DailyMetrics, history: [DailyMetrics], needMinutes: Double) -> ConditionAxis {
        let nights = baseline(history, before: today.day, days: sleepBaselineNights).filter { $0.sleepSource == today.sleepSource }
        let prior = nights.compactMap(\.validSleepMinutes)
        guard let slept = today.validSleepMinutes else {
            return ConditionAxis(kind: .sleep, status: prior.isEmpty ? .none : .waiting)
        }
        guard prior.count >= minimumSleepNights else {
            return ConditionAxis(kind: .sleep, status: .learning(remainingDays: minimumSleepNights - prior.count))
        }
        let usual = mean(prior)
        let reference = max(sleepFloorMinutes, usual)
        let shortfall = needMinutes > 0 ? mean(prior.map { max(0, needMinutes - $0) }) : 0
        let debtPenalty = min(10, shortfall / 6)
        let midpoints = (nights.suffix(sleepBaselineNights - 1) + [today]).compactMap(midpointMinutes)
        let spread = midpoints.count < 4 ? nil : deviation(midpoints)
        let regularityPenalty = spread.map { 10 * scale($0, from: 30, to: 120) } ?? 0
        let score = clamp(usualScore + (slept - reference) / 60 * 20 - debtPenalty - regularityPenalty)

        let label = usual >= sleepFloorMinutes ? "ふだん（\(hoursMinutes(usual))）" : "6時間の目安"
        var basis = [comparison(slept - reference, against: label, unit: "分", threshold: 15, more: "長い", less: "短い")]
        if debtPenalty >= 5 { basis.append("この1週間は目安の\(hoursMinutes(needMinutes))に平均\(Int(shortfall.rounded()))分届いていない") }
        if regularityPenalty >= 5 { basis.append("眠る時間帯が日によってずれている") }
        return .judged(.sleep, score: score, basis: basis.joined(separator: "。"))
    }

    // MARK: - 回復

    static func recoveryAxis(today: DailyMetrics, history: [DailyMetrics], now: Date? = nil) -> ConditionAxis {
        let past = baseline(history, before: today.day, days: recoveryBaselineDays)
        let (hrvToday, hrvPast, hrvLabel) = comparisonHRV(today, past: past, now: now)
        let heartPast = past.filter { $0.restingHeartRateSource == today.restingHeartRateSource }.compactMap(\.validHeartRate)
        let heartToday = today.validHeartRate
        guard hrvToday != nil || heartToday != nil else {
            if today.validHRV != nil || past.contains(where: { $0.hrvSource == today.hrvSource && $0.validHRV != nil }) {
                return ConditionAxis(kind: .recovery, status: .waiting, basis: "比較できる直近のHRVの記録を待っています")
            }
            return ConditionAxis(kind: .recovery, status: hrvPast.isEmpty && heartPast.isEmpty ? .none : .waiting)
        }
        let hrv = hrvToday.flatMap { value in zScore(value, hrvPast, floor: logHRVFloor).map { (z: $0, change: exp(value - mean(hrvPast)) - 1) } }
        let heart = heartToday.flatMap { value in zScore(value, heartPast, floor: 1).map { (z: $0, change: value - mean(heartPast)) } }
        let combined: Double
        switch (hrv, heart) {
        case let (hrv?, heart?): combined = 0.6 * hrv.z - 0.4 * heart.z
        case let (hrv?, nil): combined = hrv.z
        case let (nil, heart?): combined = -heart.z
        case (nil, nil):
            let comparable = switch (hrvToday, heartToday) {
            case (.some, nil): hrvPast.count
            case (nil, .some): heartPast.count
            default: max(hrvPast.count, heartPast.count)
            }
            return ConditionAxis(kind: .recovery, status: .learning(remainingDays: minimumRecoveryDays - comparable))
        }
        let basis = [hrv.map { comparison(100 * $0.change, against: hrvLabel, unit: "%", threshold: 5, more: "高い", less: "低い") },
                     heart.map { comparison($0.change, against: "安静時心拍はふだん", unit: "拍", threshold: 2, more: "多い", less: "少ない") }]
            .compactMap { $0 }
        return .judged(.recovery, score: recoveryScore(combined), basis: basis.joined(separator: "、"))
    }

    private static func recoveryScore(_ deviation: Double) -> Int {
        clamp(usualScore + 15 * deviation)
    }

    private static func comparisonHRV(_ row: DailyMetrics, past: [DailyMetrics], now: Date?) -> (Double?, [Double], String) {
        let sameSource = past.filter { $0.hrvSource == row.hrvSource }
        guard row.hrvSource?.hasPrefix("apple/") == true else {
            return (row.validHRV.map(log), sameSource.compactMap(\.validHRV).map(log), "HRVはふだん")
        }
        if let now {
            let values = HRVSample.recentValues(in: row, now: now).map(log)
            let reference = row.comparableHRV.filter { $0.isFinite && $0 > 0 }.map(log)
            if reference.count >= minimumRecoveryDays {
                let byBand = Dictionary(grouping: values) { value in
                    zScore(value, reference, floor: logHRVFloor).map { ConditionAxis.band(.recovery, score: recoveryScore($0)) }
                }
                if let median = byBand.values.first(where: { $0.count >= 2 }).flatMap(EaseSignal.median) {
                    return (median, reference, "直近のHRVは同じ時間帯のふだん")
                }
            } else if row.sleepingHRV == nil, let first = values.first,
                      values.count >= 2 || sameSource.count < minimumRecoveryDays {
                return (first, reference, "直近のHRVは同じ時間帯のふだん")
            }
        }
        return (row.sleepingHRV.map(log), sameSource.compactMap(\.sleepingHRV).map(log), "睡眠中のHRVはふだん")
    }

    // MARK: - 予定

    static func scheduleAxis(_ today: DailyMetrics) -> ConditionAxis {
        guard let count = today.eventCount, let busy = today.fixedMinutes,
              let late = today.lateEventCount, let block = today.longestBusyMinutes else {
            return ConditionAxis(kind: .schedule, status: .none)
        }
        let score = clamp(100 - Double(count) * 5 - max(0, busy / 60 - 2) * 7 - Double(late) * 15 - max(0, block / 60 - 2) * 10)
        guard count > 0 else { return .judged(.schedule, score: score, basis: "今日の予定はなし") }
        var basis = ["予定\(count)件・計\(hoursMinutes(busy))"]
        if late > 0 { basis.append("21時以降\(late)件") }
        if block >= 120 { basis.append("続けて\(hoursMinutes(block))") }
        return .judged(.schedule, score: score, basis: basis.joined(separator: "・"))
    }

    // MARK: - 全体の段階

    /// 本人の過去の点数と比べた段階。比べる日数が足りないあいだは、ブッチングの帯（40・70）で決める。
    static func level(score: Int, pastScores: [Int]) -> String {
        guard pastScores.count >= minimumLevelDays else {
            return score < 40 ? "low" : score >= 70 ? "good" : "steady"
        }
        let values = pastScores.map(Double.init)
        let mean = mean(values)
        let spread = max(5, deviation(values))
        if Double(score) <= mean - 0.75 * spread || score < 40 { return "low" }
        if Double(score) >= mean + 0.5 * spread && score >= 70 { return "good" }
        return "steady"
    }

    // MARK: - 計算の部品

    private static func baseline(_ history: [DailyMetrics], before day: String, days: Int) -> [DailyMetrics] {
        let first = EaseSignal.dayString(days, before: day)
        return history.filter { first <= $0.day && $0.day < day }
    }

    private static func hoursMinutes(_ minutes: Double) -> String {
        let total = Int(minutes.rounded())
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    private static func comparison(_ difference: Double, against label: String, unit: String, threshold: Double,
                                   more: String, less: String) -> String {
        let amount = Int(abs(difference).rounded())
        if abs(difference) < threshold { return "\(label)並み" }
        return "\(label)より\(amount)\(unit)\(difference > 0 ? more : less)"
    }

    /// 正午を起点にした、眠りの中間の時刻（分）。日付をまたいでも連続した値になる。
    private static func midpointMinutes(_ day: DailyMetrics) -> Double? {
        guard let start = day.sleepStart, let end = day.sleepEnd, end > start else { return nil }
        let midpoint = start.addingTimeInterval(end.timeIntervalSince(start) / 2)
        let parts = Calendar.current.dateComponents([.hour, .minute], from: midpoint)
        let minutes = Double((parts.hour ?? 0) * 60 + (parts.minute ?? 0))
        return minutes < 720 ? minutes + 1440 : minutes
    }

    private static func zScore(_ value: Double, _ past: [Double], floor: Double) -> Double? {
        guard past.count >= minimumRecoveryDays else { return nil }
        return (value - mean(past)) / max(floor, deviation(past))
    }

    private static func mean(_ values: [Double]) -> Double {
        values.isEmpty ? 0 : values.reduce(0, +) / Double(values.count)
    }

    private static func deviation(_ values: [Double]) -> Double {
        guard !values.isEmpty else { return 0 }
        let average = mean(values)
        return (values.reduce(0) { $0 + ($1 - average) * ($1 - average) } / Double(values.count)).squareRoot()
    }

    private static func scale(_ value: Double, from low: Double, to high: Double) -> Double {
        min(1, max(0, (value - low) / (high - low)))
    }

    private static func clamp(_ value: Double) -> Int {
        Int(min(100, max(0, value)).rounded())
    }
}
