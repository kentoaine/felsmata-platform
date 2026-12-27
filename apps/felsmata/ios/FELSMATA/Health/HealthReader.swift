import Foundation
import HealthKit

struct SleepSegment: Equatable {
    enum Stage { case core, deep, rem }

    var stage: Stage
    var start: Date
    var end: Date
    let sourceID: String
}

struct NightSummary: Equatable {
    var day: String
    let sourceID: String
    var start: Date
    var end: Date
    var asleepMinutes: Double
    var deepMinutes: Double?
    var remMinutes: Double?

    var metrics: DailyMetrics {
        DailyMetrics(day: day, sleepMinutes: asleepMinutes, deepMinutes: deepMinutes, remMinutes: remMinutes,
                     sleepStart: start, sleepEnd: end, sleepSource: "apple/" + sourceID)
    }
}

enum SleepNights {
    private static let nightGap: TimeInterval = 3 * 3600
    private static let rankingDays = 14

    private struct SourceNights {
        let id: String
        let nights: [NightSummary]
        let recentCount: Int
        let hasStages: Bool

        func preferred(to other: Self) -> Bool {
            if recentCount != other.recentCount { return recentCount > other.recentCount }
            if hasStages != other.hasStages { return hasStages }
            return id < other.id
        }
    }

    static func summarize(_ segments: [SleepSegment], now: Date = .now, calendar: Calendar = Timestamp.localCalendar) -> [NightSummary] {
        let firstDay = calendar.date(byAdding: .day, value: 1 - rankingDays, to: calendar.startOfDay(for: now)) ?? now
        let sources = Dictionary(grouping: segments.filter { $0.end <= now }, by: \.sourceID).map { id, records in
            let nights = sourceNights(records, calendar: calendar)
            let recent = nights.filter { (firstDay...now).contains($0.end) }
            return SourceNights(id: id, nights: nights, recentCount: Set(recent.map(\.day)).count,
                                hasStages: recent.contains { $0.deepMinutes != nil || $0.remMinutes != nil })
        }.sorted { $0.preferred(to: $1) }

        var chosen: [NightSummary] = []
        for source in sources {
            for night in source.nights where !chosen.contains(where: { sameNight($0, night) }) {
                chosen.append(night)
            }
        }
        var byDay: [String: NightSummary] = [:]
        for night in chosen where (byDay[night.day]?.asleepMinutes ?? 0) < night.asleepMinutes {
            byDay[night.day] = night
        }
        return byDay.values.sorted { $0.day < $1.day }
    }

    private static func sameNight(_ first: NightSummary, _ second: NightSummary) -> Bool {
        let laterStart = max(first.start, second.start)
        let earlierEnd = min(first.end, second.end)
        return laterStart.timeIntervalSince(earlierEnd) < nightGap
    }

    private static func sourceNights(_ segments: [SleepSegment], calendar: Calendar) -> [NightSummary] {
        let sorted = segments.filter { $0.end > $0.start }.sorted { $0.start < $1.start }
        var nights: [[SleepSegment]] = []
        var lastEnd: Date?
        for segment in sorted {
            if let end = lastEnd, segment.start.timeIntervalSince(end) < nightGap {
                nights[nights.count - 1].append(segment)
                lastEnd = max(end, segment.end)
            } else {
                nights.append([segment])
                lastEnd = segment.end
            }
        }
        return nights.compactMap { night in
            let asleep = unionMinutes(night)
            guard asleep >= 60, let first = night.first, let end = night.map(\.end).max() else { return nil }
            let deep = night.filter { $0.stage == .deep }
            let rem = night.filter { $0.stage == .rem }
            return NightSummary(day: Timestamp.day(end, calendar: calendar), sourceID: first.sourceID,
                                start: first.start, end: end, asleepMinutes: asleep,
                                deepMinutes: deep.isEmpty ? nil : unionMinutes(deep),
                                remMinutes: rem.isEmpty ? nil : unionMinutes(rem))
        }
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

    private static func sourceID(_ sample: HKSample) -> String? {
        let revision = sample.sourceRevision
        let model = [revision.productType, sample.device?.model, sample.device?.hardwareVersion]
            .compactMap { $0 }.filter { !$0.isEmpty }
        guard !model.isEmpty else { return nil }
        return ([revision.source.bundleIdentifier] + model).joined(separator: "/")
    }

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
            guard let sourceID = Self.sourceID(sample) else { return nil }
            return SleepSegment(stage: stage, start: sample.startDate, end: sample.endDate, sourceID: sourceID)
        }
        return SleepNights.summarize(segments, now: now)
    }

    private func hrvSamples(days: Int, now: Date) async throws -> [HRVSample] {
        guard Self.isAvailable else { return [] }
        let calendar = Calendar.current
        let start = calendar.date(byAdding: .day, value: -days, to: calendar.startOfDay(for: now)) ?? now
        let predicate = HKQuery.predicateForSamples(withStart: start, end: now, options: .strictEndDate)
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: HKQuantityType(.heartRateVariabilitySDNN), predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.endDate)])
        return try await descriptor.result(for: store).compactMap(Self.hrvSample)
    }

    private static func hrvSample(_ sample: HKQuantitySample) -> HRVSample? {
        guard (sample.metadata?[HKMetadataKeyWasUserEntered] as? Bool) != true,
              let sourceID = sourceID(sample) else { return nil }
        return HRVSample(end: sample.endDate, value: sample.quantity.doubleValue(for: .secondUnit(with: .milli)),
                         sourceID: sourceID, start: sample.startDate)
    }

    @MainActor func observeHRV(from now: Date, receive: @MainActor ([HRVSample]) async -> Void) async throws {
        guard Self.isAvailable else { return }
        let calendar = Calendar.current
        let start = calendar.date(byAdding: .day, value: -ConditionEstimator.recoveryBaselineDays,
                                  to: calendar.startOfDay(for: now))
        let window = HKQuery.predicateForSamples(withStart: start, end: nil, options: .strictEndDate)
        let query = HKAnchoredObjectQueryDescriptor(
            predicates: [.quantitySample(type: HKQuantityType(.heartRateVariabilitySDNN), predicate: window)], anchor: nil)
        var readings: [UUID: HRVSample] = [:]
        for try await result in query.results(for: store) {
            try Task.checkCancellation()
            for item in result.deletedObjects { readings.removeValue(forKey: item.uuid) }
            for item in result.addedSamples { readings[item.uuid] = Self.hrvSample(item) }
            await receive(Array(readings.values))
        }
    }

    /// 日ごとの平均。キーは yyyy-MM-dd。
    func dailyAverage(_ identifier: HKQuantityTypeIdentifier, unit: HKUnit, days: Int, now: Date = .now) async throws -> [String: Double] {
        guard Self.isAvailable else { return [:] }
        let calendar = Timestamp.localCalendar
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

    func metrics(days: Int, now: Date = .now) async throws -> [DailyMetrics] {
        async let nights = nights(days: days, now: now)
        async let hrv = hrvSamples(days: days, now: now)
        async let heart = dailyAverage(.restingHeartRate, unit: .count().unitDivided(by: .minute()), days: days, now: now)
        async let breath = dailyAverage(.respiratoryRate, unit: .count().unitDivided(by: .minute()), days: days, now: now)
        let (nightList, samples, heartByDay, breathByDay) = try await (nights, hrv, heart, breath)
        var byDay = Dictionary(uniqueKeysWithValues: nightList.map { ($0.day, $0.metrics) })
        let today = Timestamp.day(now)
        if byDay[today] == nil, let last = nightList.last {
            byDay[today] = DailyMetrics(day: today, sleepSource: last.metrics.sleepSource)
        }
        HRVSample.record(samples, in: &byDay, now: now)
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
            row.recordSources(sources)
            byDay[day] = row
        }
        return byDay.values.sorted { $0.day < $1.day }
    }
}
