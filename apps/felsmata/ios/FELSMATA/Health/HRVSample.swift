import Foundation

struct HRVSample: Equatable {
    let end: Date
    let value: Double
    let sourceID: String
    var start: Date?

    private static let recentCount = 3

    private struct Source {
        let id: String
        let days: [String: [HRVSample]]
        let baselineDayCount: Int

        func sleepingAverage(_ row: DailyMetrics, through now: Date, calendar: Calendar) -> Double? {
            guard let start = row.sleepStart, let end = row.sleepEnd, end > start, end <= now,
                  end.timeIntervalSince(start) <= 86_400, Timestamp.day(end, calendar: calendar) == row.day else { return nil }
            let from = Timestamp.day(start, calendar: calendar)
            let combined = (from == row.day ? [] : days[from] ?? []) + (days[row.day] ?? [])
            let values = combined.filter { ($0.start ?? $0.end) >= start && $0.end <= end }.map(\.value)
            return values.count >= 2 ? values.reduce(0, +) / Double(values.count) : nil
        }

        func comparison(around instant: Date, from first: String, until today: String, calendar: Calendar) -> [Double] {
            func clock(_ end: Date) -> Int {
                calendar.component(.hour, from: end) * 60 + calendar.component(.minute, from: end)
            }
            let minute = clock(instant)
            return days.keys.sorted().compactMap { date in
                guard first <= date, date < today else { return nil }
                let matched = (days[date] ?? []).filter {
                    let distance = abs(clock($0.end) - minute)
                    return min(distance, 1440 - distance) <= 90
                }
                return EaseSignal.median(matched.map(\.value))
            }
        }
    }

    static func record(_ samples: [Self], in rows: inout [String: DailyMetrics], now: Date, calendar: Calendar = Timestamp.localCalendar) {
        let today = Timestamp.day(now, calendar: calendar)
        let first = EaseSignal.dayString(ConditionEstimator.recoveryBaselineDays, before: today)
        let sources = Dictionary(grouping: samples, by: \.sourceID).compactMap { id, records -> Source? in
            let days = Dictionary(grouping: independent(records, through: now)) { Timestamp.day($0.end, calendar: calendar) }
            guard !days.isEmpty else { return nil }
            let count = days.keys.filter { first <= $0 && $0 < today }.count
            return Source(id: id, days: days, baselineDayCount: count)
        }.sorted {
            if $0.baselineDayCount != $1.baselineDayCount { return $0.baselineDayCount > $1.baselineDayCount }
            return $0.id < $1.id
        }

        for source in sources {
            for (day, readings) in source.days where rows[day]?.hrv == nil {
                var row = rows[day] ?? DailyMetrics(day: day)
                row.hrv = readings.reduce(0) { $0 + $1.value } / Double(readings.count)
                row.hrvSource = "apple/" + source.id
                row.sleepingHRV = source.sleepingAverage(row, through: now, calendar: calendar)
                if day == today, let last = readings.last {
                    row.recentHRV = Array(readings.suffix(recentCount))
                    row.comparableHRV = source.comparison(around: last.end, from: first, until: today, calendar: calendar)
                }
                rows[day] = row
            }
        }
        if rows[today]?.hrvSource == nil, let source = sources.first {
            rows[today, default: DailyMetrics(day: today)].hrvSource = "apple/" + source.id
        }
    }

    static func recentValues(in row: DailyMetrics, now: Date) -> [Double] {
        guard row.day == Timestamp.planDay(now) else { return [] }
        let samples = row.recentHRV.filter { sample in
            let start = sample.start ?? sample.end
            return "apple/" + sample.sourceID == row.hrvSource && now.timeIntervalSince(start) <= CapacityReading.tiredSpan
                && Timestamp.planDay(start) == row.day
        }
        return independent(samples, through: now).suffix(recentCount).map(\.value)
    }

    private static func independent(_ records: [Self], through now: Date) -> [Self] {
        let valid = records.filter {
            !$0.sourceID.isEmpty && $0.value.isFinite && $0.value > 0 && ($0.start ?? $0.end) <= $0.end && $0.end <= now
        }
        let byEnd = Dictionary(grouping: valid, by: \.end)
        var readings: [Self] = []
        for end in byEnd.keys.sorted() {
            guard let matches = byEnd[end], let sample = matches.first, matches.allSatisfy({ $0 == sample }) else { continue }
            if let previous = readings.last, (sample.start ?? end) < previous.end { continue }
            readings.append(sample)
        }
        return readings
    }
}
