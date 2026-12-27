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
    var id: String { name }
    let name: String
    let value: String
    let fraction: Double
    let color: Color
}

struct MetricTile: Identifiable {
    var id: String { name }
    let symbol: String
    let value: String
    let name: String
}

extension ConditionAxis {
    var symbol: String {
        switch kind {
        case .sleep: "bed.double"
        case .recovery: "waveform.path.ecg"
        case .schedule: "calendar"
        }
    }

    var color: Color {
        switch kind {
        case .sleep: Theme.lavender
        case .recovery: Theme.action
        case .schedule: Theme.blue
        }
    }
}

struct Metric: Identifiable {
    var id: ConditionAxis.Kind { axis.kind }
    let axis: ConditionAxis
    let series: [MetricSeries]
    let segments: [MetricSegment]
    let tiles: [MetricTile]
}

struct MetricBuilder {
    private let rows: [DailyMetrics]
    private let today: DailyMetrics?
    private let now: Date
    private let calendar: Calendar
    let condition: ConditionEstimate?

    init(_ rows: [DailyMetrics], condition: ConditionEstimate?, now: Date, calendar: Calendar = Timestamp.localCalendar) {
        self.now = now
        self.calendar = calendar
        let day = Timestamp.day(now, calendar: calendar)
        var display = rows.filter { $0.day <= day }
        if let index = display.lastIndex(where: { $0.day == day }) {
            if let condition { display[index].record(condition) }
            self.condition = condition
            today = display[index]
        } else {
            self.condition = nil
            today = nil
        }
        self.rows = display
    }

    var axes: [ConditionAxis] {
        condition?.axes ?? ConditionAxis.Kind.allCases.map { ConditionAxis(kind: $0, status: .waiting) }
    }

    var week: [(day: String, value: Int?)] {
        let symbols = ["日", "月", "火", "水", "木", "金", "土"]
        return (0..<7).reversed().compactMap { offset in
            guard let date = calendar.date(byAdding: .day, value: -offset, to: now) else { return nil }
            let day = Timestamp.day(date, calendar: calendar)
            let row = rows.last { $0.day == day }
            let hasHealthScore = row?.sleepScore != nil || row?.recoveryScore != nil
            let score = offset == 0 ? condition?.score : (hasHealthScore ? row?.score : nil)
            return (symbols[calendar.component(.weekday, from: date) - 1], score)
        }
    }

    func detail(for axis: ConditionAxis, openTaskCount: Int) -> Metric {
        let selected = today ?? rows.last
        let dates = rows.compactMap { row in
            Timestamp.date(day: row.day, calendar: calendar).map { (date: $0, row: row) }
        }
        func series(_ id: String, unit: String, decimals: Int = 0, about: String,
                    matching sources: [KeyPath<DailyMetrics, String?>] = [],
                    _ value: (DailyMetrics) -> Double?) -> MetricSeries? {
            let values = dates.compactMap { date, row -> DayValue? in
                guard sources.allSatisfy({ row[keyPath: $0] == selected?[keyPath: $0] }),
                      let amount = value(row), amount.isFinite else { return nil }
                return DayValue(date: date, value: amount)
            }
            return values.isEmpty ? nil : MetricSeries(id: id, unit: unit, decimals: decimals, about: about, values: values)
        }

        switch axis.kind {
        case .sleep:
            let lines = [
                series("スコア", unit: "", about: "ふだんの長さを60として、直近の睡眠時間と眠る時間帯のずれを加味した目安。",
                       matching: [\.sleepSource]) { $0.sleepScore.map(Double.init) },
                series("時間", unit: "時間", decimals: 1, about: "眠っていた時間の合計。",
                       matching: [\.sleepSource]) { $0.validSleepMinutes.map { $0 / 60 } },
                series("深い睡眠", unit: "分", about: "深い睡眠として記録された時間。", matching: [\.sleepSource]) { $0.deepMinutes },
                series("レム", unit: "分", about: "レム睡眠として記録された時間。", matching: [\.sleepSource]) { $0.remMinutes }
            ].compactMap { $0 }
            return Metric(axis: axis, series: lines, segments: sleepSegments, tiles: [
                MetricTile(symbol: "moon", value: today?.sleepStart.map(clockTime) ?? "–", name: "就寝"),
                MetricTile(symbol: "sun.max", value: today?.sleepEnd.map(clockTime) ?? "–", name: "起床"),
                MetricTile(symbol: "clock", value: duration(today?.validSleepMinutes), name: "合計")
            ])
        case .recovery:
            let lines = [
                series("スコア", unit: "", about: "HRVや安静時心拍を、過去4週間と比べた目安。ふだん並みが60。",
                       matching: [\.hrvSource, \.restingHeartRateSource]) { $0.recoveryScore.map(Double.init) },
                series("HRV", unit: "ms", decimals: 1, about: "グラフは1日の平均。Appleヘルスケアの回復の目安には睡眠中の記録を使い、直近の変化は同じ時間帯と比べます。",
                       matching: [\.hrvSource]) { $0.validHRV },
                series("安静時心拍", unit: "bpm", about: "安静時の1分あたりの心拍数。",
                       matching: [\.restingHeartRateSource]) { $0.validHeartRate },
                series("呼吸", unit: "回/分", about: "1分あたりの呼吸の回数。") { $0.respiratoryRate }
            ].compactMap { $0 }
            return Metric(axis: axis, series: lines, segments: [], tiles: [
                MetricTile(symbol: "waveform.path.ecg", value: rounded(today?.validHRV), name: "HRV ms"),
                MetricTile(symbol: "heart", value: rounded(today?.validHeartRate), name: "心拍 bpm"),
                MetricTile(symbol: "wind", value: rounded(today?.respiratoryRate), name: "呼吸 回/分")
            ])
        case .schedule:
            let lines = [
                series("スコア", unit: "", about: "予定の件数・合計時間・21時以降の予定・続けて埋まっている長さから見た、ゆとりの目安。") { $0.scheduleScore.map(Double.init) },
                series("空き", unit: "時間", decimals: 1, about: "起きている時間のうち、予定が入っていない時間。") { $0.freeMinutes.map { $0 / 60 } },
                series("固定の予定", unit: "時間", decimals: 1, about: "授業や会議など、動かせない予定の合計。") { $0.fixedMinutes.map { $0 / 60 } }
            ].compactMap { $0 }
            return Metric(axis: axis, series: lines, segments: scheduleSegments, tiles: [
                MetricTile(symbol: "calendar", value: today?.eventCount.map(String.init) ?? "–", name: "予定"),
                MetricTile(symbol: "checkmark.square", value: String(openTaskCount), name: "タスク"),
                MetricTile(symbol: "arrow.left.and.right", value: duration(today?.longestFreeMinutes), name: "最長の空き")
            ])
        }
    }

    private var sleepSegments: [MetricSegment] {
        guard let total = today?.validSleepMinutes, let deep = today?.deepMinutes, let rem = today?.remMinutes,
              deep >= 0, rem >= 0, deep + rem <= total else { return [] }
        let light = total - (deep + rem)
        return [MetricSegment(name: "浅い", value: duration(light), fraction: light / total, color: Theme.blue),
                MetricSegment(name: "レム", value: duration(rem), fraction: rem / total, color: Theme.lavender),
                MetricSegment(name: "深い", value: duration(deep), fraction: deep / total, color: Theme.magenta)]
    }

    private var scheduleSegments: [MetricSegment] {
        guard let free = today?.freeMinutes, let fixed = today?.fixedMinutes, free >= 0, fixed >= 0,
              (free + fixed).isFinite, free + fixed > 0 else { return [] }
        return [MetricSegment(name: "空き", value: duration(free), fraction: free / (free + fixed), color: Theme.action),
                MetricSegment(name: "予定", value: duration(fixed), fraction: fixed / (free + fixed), color: Theme.blue)]
    }

    private func duration(_ minutes: Double?) -> String {
        guard let minutes, let total = Int(exactly: minutes.rounded()) else { return "–" }
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    private func rounded(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        return String(format: "%.0f", value)
    }

    private func clockTime(_ date: Date) -> String {
        ClockTime.text(minutes: ClockTime.minutes(date, calendar: calendar))
    }
}
