import Foundation
import HealthKit

struct SleepSegment: Equatable {
    enum Stage { case core, deep, rem }

    var stage: Stage
    var start: Date
    var end: Date
}

struct NightSummary: Equatable {
    var day: String
    var start: Date
    var end: Date
    var asleepMinutes: Double
    var deepMinutes: Double?
    var remMinutes: Double?
}

enum SleepNights {
    /// 眠りの記録を、起きた日ごとの一晩にまとめる。複数の機器が同じ時間を記録していても二重に数えない。
    static func summarize(_ segments: [SleepSegment], calendar: Calendar = .current) -> [NightSummary] {
        let sorted = segments.filter { $0.end > $0.start }.sorted { $0.start < $1.start }
        var nights: [[SleepSegment]] = []
        for segment in sorted {
            if let last = nights.last?.map(\.end).max(), segment.start.timeIntervalSince(last) < 3 * 3600 {
                nights[nights.count - 1].append(segment)
            } else {
                nights.append([segment])
            }
        }
        var byDay: [String: NightSummary] = [:]
        for night in nights {
            let asleep = unionMinutes(night)
            guard asleep >= 60, let start = night.map(\.start).min(), let end = night.map(\.end).max() else { continue }
            let deep = night.filter { $0.stage == .deep }
            let rem = night.filter { $0.stage == .rem }
            let summary = NightSummary(day: Timestamp.day(end, calendar: calendar), start: start, end: end, asleepMinutes: asleep,
                                       deepMinutes: deep.isEmpty ? nil : unionMinutes(deep),
                                       remMinutes: rem.isEmpty ? nil : unionMinutes(rem))
            if (byDay[summary.day]?.asleepMinutes ?? 0) < asleep { byDay[summary.day] = summary }
        }
        return byDay.values.sorted { $0.day < $1.day }
    }

    static func unionMinutes(_ segments: [SleepSegment]) -> Double {
        var total = 0.0
        var cursor: Date?
        for segment in segments.sorted(by: { $0.start < $1.start }) {
            let start = max(segment.start, cursor ?? segment.start)
            if segment.end > start { total += segment.end.timeIntervalSince(start) / 60 }
            cursor = max(cursor ?? segment.end, segment.end)
        }
        return total
    }
}

/// ヘルスケアからの読み取り。値は端末の外に出さない。
struct HealthReader {
    private let store = HKHealthStore()

    static var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    private static let quantities: [HKQuantityTypeIdentifier] = [.heartRateVariabilitySDNN, .restingHeartRate, .respiratoryRate]

    func requestAccess() async throws {
        guard Self.isAvailable else { return }
        let types: Set<HKObjectType> = Set(Self.quantities.map { HKQuantityType($0) } as [HKObjectType])
            .union([HKCategoryType(.sleepAnalysis)])
        try await store.requestAuthorization(toShare: [], read: types)
    }

    func nights(days: Int, now: Date = .now) async throws -> [NightSummary] {
        guard Self.isAvailable else { return [] }
        let start = Calendar.current.date(byAdding: .day, value: -days, to: now) ?? now
        let predicate = HKQuery.predicateForSamples(withStart: start, end: now)
        let descriptor = HKSampleQueryDescriptor(predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: predicate)],
                                                 sortDescriptors: [SortDescriptor(\.startDate)])
        let segments: [SleepSegment] = try await descriptor.result(for: store).compactMap { sample -> SleepSegment? in
            let stage: SleepSegment.Stage
            switch HKCategoryValueSleepAnalysis(rawValue: sample.value) {
            case .asleepDeep: stage = .deep
            case .asleepREM: stage = .rem
            case .asleepCore, .asleepUnspecified: stage = .core
            default: return nil
            }
            return SleepSegment(stage: stage, start: sample.startDate, end: sample.endDate)
        }
        return SleepNights.summarize(segments)
    }

    /// 日ごとの平均。キーは yyyy-MM-dd。
    func dailyAverage(_ identifier: HKQuantityTypeIdentifier, unit: HKUnit, days: Int, now: Date = .now) async throws -> [String: Double] {
        guard Self.isAvailable else { return [:] }
        let calendar = Calendar.current
        let anchor = calendar.startOfDay(for: now)
        let start = calendar.date(byAdding: .day, value: -days, to: anchor) ?? anchor
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: HKQuantityType(identifier), predicate: HKQuery.predicateForSamples(withStart: start, end: now)),
            options: .discreteAverage, anchorDate: anchor, intervalComponents: DateComponents(day: 1))
        var result: [String: Double] = [:]
        try await descriptor.result(for: store).enumerateStatistics(from: start, to: now) { statistics, _ in
            if let value = statistics.averageQuantity()?.doubleValue(for: unit) {
                result[Timestamp.day(statistics.startDate, calendar: calendar)] = value
            }
        }
        return result
    }

    func metrics(days: Int) async throws -> [DailyMetrics] {
        async let nights = nights(days: days)
        async let hrv = dailyAverage(.heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), days: days)
        async let heart = dailyAverage(.restingHeartRate, unit: .count().unitDivided(by: .minute()), days: days)
        async let breath = dailyAverage(.respiratoryRate, unit: .count().unitDivided(by: .minute()), days: days)
        let (nightList, hrvByDay, heartByDay, breathByDay) = try await (nights, hrv, heart, breath)
        var byDay: [String: DailyMetrics] = [:]
        for night in nightList {
            byDay[night.day] = DailyMetrics(day: night.day, sleepMinutes: night.asleepMinutes, deepMinutes: night.deepMinutes,
                                            remMinutes: night.remMinutes, sleepStart: night.start, sleepEnd: night.end)
        }
        for (day, value) in hrvByDay { byDay[day, default: DailyMetrics(day: day)].hrv = value }
        for (day, value) in heartByDay { byDay[day, default: DailyMetrics(day: day)].restingHeartRate = value }
        for (day, value) in breathByDay { byDay[day, default: DailyMetrics(day: day)].respiratoryRate = value }
        return byDay.values.sorted { $0.day < $1.day }
    }
}

enum MetricMerge {
    /// 指標ごとに選んだ出どころ（Apple ヘルスケア / Oura）の値を採る。選んだ側に値がない日は空のままにする。
    static func merge(apple: [DailyMetrics], oura: [OuraNight], sources: MetricSources) -> [DailyMetrics] {
        var byDay = Dictionary(uniqueKeysWithValues: apple.map { ($0.day, $0) })
        let ouraByDay = Dictionary(oura.map { ($0.date, $0) }) { first, _ in first }
        for day in Set(byDay.keys).union(ouraByDay.keys) {
            var row = byDay[day] ?? DailyMetrics(day: day)
            let night = ouraByDay[day]
            if sources.sleep == "oura" {
                row.sleepMinutes = night?.asleepMinutes.map(Double.init)
                row.sleepStart = night.flatMap { Timestamp.parse($0.start) }
                row.sleepEnd = night.flatMap { Timestamp.parse($0.end) }
                row.deepMinutes = nil
                row.remMinutes = nil
            }
            if sources.hrv == "oura" { row.hrv = night?.hrv }
            if sources.restingHeartRate == "oura" { row.restingHeartRate = night?.restingHeartRate }
            byDay[day] = row
        }
        return byDay.values.sorted { $0.day < $1.day }
    }
}
