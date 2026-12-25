import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct MetricSourceTests {
    private var previous: [DailyMetrics] {
        (11...17).map {
            DailyMetrics(day: "2026-12-\($0)", sleepMinutes: 450, hrv: 20, restingHeartRate: 55,
                         sleepSource: "apple", hrvSource: "apple", restingHeartRateSource: "apple")
        }
    }

    @Test func existingMetricsRemainUnattributedAfterUpgrade() throws {
        let queue = try DatabaseQueue()
        let migrator = LocalDatabase.migrator
        try migrator.migrate(queue, upTo: "planningPlaces")
        try queue.write { db in
            try db.execute(sql: "INSERT INTO dailyMetrics (day, sleepMinutes, hrv) VALUES ('2026-12-17', 400, 40)")
        }
        try migrator.migrate(queue)
        try queue.write { db in
            let previous = try #require(try DailyMetrics.fetchOne(db, key: "2026-12-17"))
            #expect(previous == DailyMetrics(day: "2026-12-17", sleepMinutes: 400, hrv: 40))
            var current = previous
            current.recordSources(MetricSources())
            #expect(!current.hasSameSources(as: previous))
            try current.save(db)
            #expect(try DailyMetrics.fetchOne(db, key: "2026-12-17") == current)
        }
    }

    @Test func noFallbackWhenTheChosenSourceIsUnavailable() throws {
        var sources = MetricSources()
        sources.hrv = "oura"
        let merged = try #require(MetricMerge.merge(apple: previous, oura: [], sources: sources).last)
        #expect(merged.hrvSource == "oura" && merged.hrv == nil)
        #expect(merged.restingHeartRateSource == "apple" && merged.restingHeartRate == 55)
        #expect(merged.sleepSource == "apple" && merged.sleepMinutes == 450)
    }

    @Test func newSleepSourceNeedsItsOwnNights() {
        let today = DailyMetrics(day: "2026-12-18", sleepMinutes: 300, sleepSource: "oura")
        #expect(RestLevel.judge(metrics: previous + [today], day: today.day) == .unknown)
        let axis = ConditionEstimator.sleepAxis(today: today, history: previous, needMinutes: 450)
        #expect(axis.status == .learning(remainingDays: 3))
        let oura = previous.map { DailyMetrics(day: $0.day, sleepMinutes: 450, sleepSource: "oura") }
        #expect(RestLevel.judge(metrics: oura + [today], day: today.day) == .veryShort)
        #expect(ConditionEstimator.sleepAxis(today: today, history: oura, needMinutes: 450).score != nil)
    }

    @Test func recoveryComparesEachMetricWithItsOwnSource() throws {
        var today = DailyMetrics(day: "2026-12-18", hrv: 60, hrvSource: "oura", restingHeartRateSource: "apple")
        let waiting = ConditionEstimator.recoveryAxis(today: today, history: previous)
        #expect(waiting.status == .learning(remainingDays: 7))
        today.restingHeartRate = 55
        let judged = ConditionEstimator.recoveryAxis(today: today, history: previous)
        #expect(judged.score == Int(ConditionEstimator.usualScore))
        #expect(judged.basis?.contains("HRV") == false)
        let now = try #require(Timestamp.date(day: today.day, calendar: .current))
        let metrics = MetricBuilder.metrics(from: previous + [today], condition: nil, openTaskCount: 0, now: now)
        let lines = try #require(metrics.first { $0.id == "回復" }?.series)
        #expect(lines.first { $0.id == "HRV" }?.values.map(\.value) == [60])
        #expect(lines.first { $0.id == "安静時心拍" }?.values.count == 8)
    }

    @Test func invalidReadingsNeverCreateAnEstimate() {
        let today = DailyMetrics(day: "2026-12-18", sleepMinutes: .nan, hrv: .infinity, restingHeartRate: -1,
                                 sleepSource: "apple", hrvSource: "apple", restingHeartRateSource: "apple")
        let estimate = ConditionEstimator.estimate(today: today, history: previous, sleepNeedMinutes: 450)
        #expect(estimate.score == nil && estimate.level == nil)
        #expect(estimate.sleep.status == .waiting && estimate.recovery.status == .waiting)
    }
}
