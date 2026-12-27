import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct ConditionViewTests {
    @Test func weekDistinguishesZeroMissingAndScheduleOnlyRecords() throws {
        let now = TestDay.at(12)
        let today = DailyMetrics(day: "2026-12-07", fixedMinutes: 0, eventCount: 0, lateEventCount: 0, longestBusyMinutes: 0)
        let condition = ConditionEstimator.estimate(today: today, history: [], sleepNeedMinutes: 420)
        let rows = [
            DailyMetrics(day: "2026-11-30", score: 30, sleepScore: 30),
            DailyMetrics(day: "2026-12-01", score: 0, recoveryScore: 0),
            DailyMetrics(day: "2026-12-02", score: 100, scheduleScore: 100),
            DailyMetrics(day: "2026-12-05", score: 80, sleepScore: 80),
            today
        ]
        let display = MetricBuilder(rows, condition: condition, now: now, calendar: TestDay.tokyo)
        #expect(display.week.map(\.day) == ["火", "水", "木", "金", "土", "日", "月"])
        #expect(display.week.map(\.value) == [0, nil, nil, nil, 80, nil, nil])
        #expect(display.condition?.level == nil)
        #expect(display.axes.map(\.score) == [nil, nil, 100])
        let schedule = display.detail(for: condition.schedule, openTaskCount: 3)
        #expect(schedule.tiles.first { $0.name == "タスク" }?.value == "3")
    }

    @Test func aNewDayDoesNotReuseYesterdaysGaugeOrMeasurements() throws {
        let rows = (1...7).map { DailyMetrics(day: "2026-12-0\($0)", sleepMinutes: 420, score: 60, sleepScore: 60) }
        let yesterday = try #require(rows.last)
        let previous = ConditionEstimator.estimate(today: yesterday, history: rows, sleepNeedMinutes: 420)
        let display = MetricBuilder(rows, condition: previous, now: TestDay.at(0, day: 8), calendar: TestDay.tokyo)
        #expect(display.condition == nil)
        #expect(display.week.map(\.value) == [60, 60, 60, 60, 60, 60, nil])
        let sleep = display.detail(for: try #require(display.axes.first), openTaskCount: 0)
        #expect(sleep.tiles.allSatisfy { $0.value == "–" })
        #expect(sleep.axis.score == nil)
        #expect(!sleep.series.isEmpty)
    }

    @Test(arguments: [false, true])
    func withoutSleepAndRecoveryTheGaugeHasNoScoreOrLevel(largeText: Bool) async throws {
        let now = TestDay.at(12)
        let store = try #require(SampleData.store(server: SampleServer(now: now)))
        let today = DailyMetrics(day: Timestamp.day(now), fixedMinutes: 0, eventCount: 0, lateEventCount: 0, longestBusyMinutes: 0)
        store.metrics = [today]
        store.condition = ConditionEstimator.estimate(today: today, history: [], sleepNeedMinutes: 420)
        let view = ConditionView().environment(store).environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(view, height: 2400)
        defer { window.isHidden = true }
        func elements() -> [NSObject] { descendantAccessibilityElements(in: host.view) }
        try await waitUntil { elements().contains { $0.accessibilityLabel == "予定" } }
        let gauge = try #require(elements().first { $0.accessibilityLabel == "今日のコンディションの目安" })
        #expect(gauge.accessibilityValue == "データなし")
        let labels = elements().compactMap(\.accessibilityLabel)
        #expect(!labels.contains("余裕あり") && !labels.contains("いつもどおり") && !labels.contains("余裕は少なめ"))
        #expect(labels.contains("睡眠") && labels.contains("回復"))
        #expect(elements().first { $0.accessibilityLabel == "予定" }?.accessibilityValue == "100点、ゆとりあり")
        #expect(labels.contains { $0.hasPrefix("今日の余力、") })
    }

    @Test func aScoredAxisOpensItsOwnHistoryAndBasis() async throws {
        let now = TestDay.at(12)
        let store = try #require(SampleData.store(server: SampleServer(now: now)))
        let previous = (1...6).map { DailyMetrics(day: "2026-12-0\($0)", sleepMinutes: 420, sleepScore: 60) }
        let today = DailyMetrics(day: Timestamp.day(now), sleepMinutes: 360, deepMinutes: 60, remMinutes: 90)
        store.metrics = previous + [today]
        store.condition = ConditionEstimator.estimate(today: today, history: previous, sleepNeedMinutes: 420)
        let view = ConditionView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view)
        defer { window.isHidden = true }
        func elements() -> [NSObject] { descendantAccessibilityElements(in: host.view) }
        try await waitUntil { elements().contains { $0.accessibilityLabel == "睡眠" } }
        let gauge = try #require(elements().first { $0.accessibilityLabel == "今日のコンディションの目安" })
        #expect(gauge.accessibilityValue == "100点満点中40点")
        #expect(elements().contains { $0.accessibilityLabel == "いつもどおり" })
        let sleep = try #require(elements().first { $0.accessibilityLabel == "睡眠" })
        #expect(sleep.accessibilityValue == "40点、短め")
        try #require(sleep.accessibilityActivate())
        try await waitUntil {
            guard let sheet = host.presentedViewController?.view else { return false }
            let labels = descendantAccessibilityElements(in: sheet).compactMap(\.accessibilityLabel)
            return labels.contains("深い睡眠") && labels.contains { $0.contains("ふだん（7:00）より60分短い") }
        }
    }
}
