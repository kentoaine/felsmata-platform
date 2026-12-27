import Foundation

struct MetricChart {
    enum Period: String, CaseIterable {
        case d30 = "30日", m3 = "3か月", m6 = "6か月", y1 = "1年"

        var daysPerPoint: Int {
            switch self {
            case .d30: 1
            case .m3: 3
            case .m6: 6
            case .y1: 12
            }
        }
    }

    struct Point: Identifiable {
        let id: Int
        let date: Date
        let value: Double
        let range: ClosedRange<Double>?

        func comparison(in period: Period, unit: String) -> (label: String, range: ClosedRange<Double>)? {
            guard period == .d30, let range else { return nil }
            let duration = unit == "時間" || unit == "分"
            if value > range.upperBound { return (duration ? "いつもより長め" : "いつもより高め", range) }
            if value < range.lowerBound { return (duration ? "いつもより短め" : "いつもより低め", range) }
            return ("いつもの範囲", range)
        }
    }

    let points: [Point]
    let bands: [[Point]]

    init(values: [DayValue], period: Period, now: Date = .now, calendar: Calendar = Timestamp.localCalendar) {
        let today = calendar.startOfDay(for: now)
        let span = period.daysPerPoint
        let pointCount = 30
        let historyDays = 14
        var byAge: [Int: [Double]] = [:]
        for item in values {
            let day = calendar.startOfDay(for: item.date)
            guard let age = calendar.dateComponents([.day], from: day, to: today).day,
                  age >= 0, age < pointCount * span + historyDays else { continue }
            byAge[age, default: []].append(item.value)
        }
        let daily = byAge.mapValues { $0.reduce(0, +) / Double($0.count) }
        let slots = (0..<pointCount).reversed().map { slot -> Point? in
            let ages = (slot * span)..<((slot + 1) * span)
            let samples = ages.flatMap { byAge[$0] ?? [] }
            guard !samples.isEmpty, let date = calendar.date(byAdding: .day, value: -ages.lowerBound, to: today) else { return nil }
            let priorDays = ages.upperBound..<(ages.upperBound + historyDays)
            return Point(id: slot, date: date, value: samples.reduce(0, +) / Double(samples.count),
                         range: Self.usualRange(priorDays.compactMap { daily[$0] }))
        }
        points = slots.compactMap { $0 }
        let continuousBands = slots.split { $0?.range == nil }
        bands = continuousBands.map { $0.compactMap { $0 } }
    }

    private static func usualRange(_ values: [Double]) -> ClosedRange<Double>? {
        guard values.count >= 7 else { return nil }
        let mean = values.reduce(0, +) / Double(values.count)
        let variance = values.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(values.count)
        let half = max(variance.squareRoot(), abs(mean) * 0.05)
        return (mean - half)...(mean + half)
    }
}
