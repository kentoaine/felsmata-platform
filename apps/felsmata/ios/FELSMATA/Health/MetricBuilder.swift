import SwiftUI

struct DayValue: Equatable {
    var date: Date
    var value: Double
}

struct MetricSeries: Identifiable {
    let id: String
    let unit: String
    var decimals = 0
    let about: String
    let values: [DayValue]

    func text(_ value: Double) -> String {
        String(format: "%.\(decimals)f", value)
    }
}

struct MetricSegment: Identifiable {
    let id = UUID()
    let name: String
    let value: String
    let fraction: Double
    let color: Color
}

struct MetricTile: Identifiable {
    let id = UUID()
    let symbol: String
    let value: String
    let name: String
}

struct Metric: Identifiable {
    let id: String
    let symbol: String
    /// 今日のこの軸の段階と根拠。まだ出ていなければ `pendingMessage` が入る。
    let axis: ConditionAxis?
    let color: Color
    let series: [MetricSeries]
    let segments: [MetricSegment]
    let tiles: [MetricTile]

    var score: Int? { axis?.score }
}

enum MetricBuilder {
    static func forDisplay(_ rows: [DailyMetrics], condition: ConditionEstimate?, now: Date) -> [DailyMetrics] {
        guard let condition, let i = rows.lastIndex(where: { $0.day == Timestamp.day(now) }) else { return rows }
        var result = rows
        result[i].record(condition)
        return result
    }

    static func metrics(from rows: [DailyMetrics], condition: ConditionEstimate?, openTaskCount: Int,
                        now: Date = .now, calendar: Calendar = .current) -> [Metric] {
        let day = Timestamp.day(now, calendar: calendar)
        let today = rows.last { $0.day == day }
        let selected = today ?? rows.last
        func series(_ id: String, unit: String, decimals: Int = 0, about: String,
                    matching sources: [KeyPath<DailyMetrics, String?>] = [],
                    _ value: (DailyMetrics) -> Double?) -> MetricSeries? {
            let values = rows.compactMap { row -> DayValue? in
                guard sources.allSatisfy({ row[keyPath: $0] == selected?[keyPath: $0] }),
                      let amount = value(row), amount.isFinite,
                      let date = Timestamp.date(day: row.day, calendar: calendar) else { return nil }
                return DayValue(date: date, value: amount)
            }
            return values.isEmpty ? nil : MetricSeries(id: id, unit: unit, decimals: decimals, about: about, values: values)
        }

        let light = today.flatMap { row -> Double? in
            guard let total = row.sleepMinutes, let deep = row.deepMinutes, let rem = row.remMinutes else { return nil }
            return max(0, total - deep - rem)
        }
        let sleepSegments: [MetricSegment] = {
            guard let row = today, let total = row.sleepMinutes, total > 0, let light, let deep = row.deepMinutes, let rem = row.remMinutes else { return [] }
            return [MetricSegment(name: "浅い", value: hoursMinutes(light), fraction: light / total, color: Theme.blue),
                    MetricSegment(name: "レム", value: hoursMinutes(rem), fraction: rem / total, color: Theme.lavender),
                    MetricSegment(name: "深い", value: hoursMinutes(deep), fraction: deep / total, color: Theme.magenta)]
        }()

        let sleep = Metric(
            id: "睡眠", symbol: "bed.double", axis: condition?.sleep, color: Theme.lavender,
            series: [series("スコア", unit: "", about: "ふだんの長さを60として、直近の不足と眠る時間帯のずれで下げた目安。",
                            matching: [\.sleepSource]) { $0.sleepScore.map(Double.init) },
                     series("時間", unit: "時間", decimals: 1, about: "眠っていた時間の合計。", matching: [\.sleepSource]) { $0.validSleepMinutes.map { $0 / 60 } },
                     series("深い睡眠", unit: "分", about: "眠りのなかで最も深い段階の長さ。", matching: [\.sleepSource]) { $0.deepMinutes },
                     series("レム", unit: "分", about: "夢を見やすい段階の長さ。", matching: [\.sleepSource]) { $0.remMinutes }].compactMap { $0 },
            segments: sleepSegments,
            tiles: [MetricTile(symbol: "moon", value: today?.sleepStart.map { clockTime($0, calendar) } ?? "–", name: "就寝"),
                    MetricTile(symbol: "sun.max", value: today?.sleepEnd.map { clockTime($0, calendar) } ?? "–", name: "起床"),
                    MetricTile(symbol: "clock", value: today?.validSleepMinutes.map(hoursMinutes) ?? "–", name: "合計")])

        let recovery = Metric(
            id: "回復", symbol: "waveform.path.ecg", axis: condition?.recovery, color: Theme.action,
            series: [series("スコア", unit: "", about: "HRV と安静時心拍を、ふだんの4週間と比べた目安。ふだん並みが60。",
                            matching: [\.hrvSource, \.restingHeartRateSource]) { $0.recoveryScore.map(Double.init) },
                     series("HRV", unit: "ms", decimals: 1, about: "グラフは1日の平均。Appleヘルスケアの回復の目安には睡眠中の記録を使い、直近の変化は同じ時間帯と比べます。",
                            matching: [\.hrvSource]) { $0.validHRV },
                     series("安静時心拍", unit: "bpm", about: "落ち着いているときの心拍。", matching: [\.restingHeartRateSource]) { $0.validHeartRate },
                     series("呼吸", unit: "回/分", decimals: 1, about: "1分あたりの呼吸の回数。") { $0.respiratoryRate }].compactMap { $0 },
            segments: [],
            tiles: [MetricTile(symbol: "waveform.path.ecg", value: today?.validHRV.map { String(Int($0.rounded())) } ?? "–", name: "HRV ms"),
                    MetricTile(symbol: "heart", value: today?.validHeartRate.map { String(Int($0.rounded())) } ?? "–", name: "心拍 bpm"),
                    MetricTile(symbol: "wind", value: today?.respiratoryRate.map { String(Int($0.rounded())) } ?? "–", name: "呼吸 回/分")])

        let scheduleSegments: [MetricSegment] = {
            guard let free = today?.freeMinutes, let fixed = today?.fixedMinutes, free + fixed > 0 else { return [] }
            return [MetricSegment(name: "空き", value: hoursMinutes(free), fraction: free / (free + fixed), color: Theme.action),
                    MetricSegment(name: "予定", value: hoursMinutes(fixed), fraction: fixed / (free + fixed), color: Theme.blue)]
        }()
        let schedule = Metric(
            id: "予定", symbol: "calendar", axis: condition?.schedule, color: Theme.blue,
            series: [series("スコア", unit: "", about: "予定の件数・合計時間・21時以降の予定・続けて埋まっている長さからみた、ゆとりの目安。") { $0.scheduleScore.map(Double.init) },
                     series("空き", unit: "時間", decimals: 1, about: "起きている時間のうち、予定が入っていない時間。") { $0.freeMinutes.map { $0 / 60 } },
                     series("固定の予定", unit: "時間", decimals: 1, about: "授業や会議など、動かせない予定の合計。") { $0.fixedMinutes.map { $0 / 60 } }].compactMap { $0 },
            segments: scheduleSegments,
            tiles: [MetricTile(symbol: "calendar", value: today?.eventCount.map(String.init) ?? "–", name: "予定"),
                    MetricTile(symbol: "checkmark.square", value: String(openTaskCount), name: "タスク"),
                    MetricTile(symbol: "arrow.left.and.right", value: today?.longestFreeMinutes.map(hoursMinutes) ?? "–", name: "最長の空き")])

        return [sleep, recovery, schedule]
    }

    /// 直近 7 日の余裕の目安。記録がない日は nil。
    static func week(from rows: [DailyMetrics], now: Date = .now, calendar: Calendar = .current) -> [(day: String, value: Int?)] {
        let byDay = Dictionary(uniqueKeysWithValues: rows.map { ($0.day, $0.score) })
        let symbols = ["日", "月", "火", "水", "木", "金", "土"]
        return (0..<7).reversed().compactMap { offset -> (day: String, value: Int?)? in
            guard let date = calendar.date(byAdding: .day, value: -offset, to: now) else { return nil }
            return (symbols[calendar.component(.weekday, from: date) - 1], byDay[Timestamp.day(date, calendar: calendar)] ?? nil)
        }
    }

    static func hoursMinutes(_ minutes: Double) -> String {
        let total = Int(minutes.rounded())
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    private static func clockTime(_ date: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}
