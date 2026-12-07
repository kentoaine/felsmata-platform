import Foundation
import Testing
@testable import FELSMATA

struct ConditionPlacementTests {
    @Test(arguments: [
        ("2026-12-07T00:30:00+09:00", "2026-12-06"),
        ("2026-12-07T03:59:00+09:00", "2026-12-06"),
        ("2026-12-07T04:00:00+09:00", "2026-12-07"),
        ("2026-12-07T09:00:00+09:00", "2026-12-07"),
        ("2026-12-01T00:30:00+09:00", "2026-11-30"),
    ])
    func conditionPlanDay(timestamp: String, expected: String) throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let now = try #require(Timestamp.parse(timestamp))
        #expect(Timestamp.planDay(now, calendar: calendar) == expected)
    }

    @Test(arguments: [
        ("low_heavy_later", "余裕の目安が低めなので、重い作業は後半に"),
        ("good_heavy_morning", "余裕の目安が高めなので、重い作業は前半に"),
        ("future_key", nil),
        (nil, nil),
    ] as [(String?, String?)])
    func reasonFromPlanResponse(key: String?, message: String?) throws {
        var response: [String: Any] = [
            "date": "2026-12-07", "level": "steady", "blocks": [], "events": [],
            "windDownAt": "2026-12-07T12:00:00Z", "bedtimeAt": "2026-12-07T13:00:00Z", "sleepDebtMinutes": 0,
        ]
        response["reasonKey"] = key
        let data = try JSONSerialization.data(withJSONObject: response)
        let plan = try APIClient.decoder.decode(DayPlanDTO.self, from: data)
        #expect(plan.reasonKey == key)
        #expect(ConditionReason.message(for: plan.reasonKey) == message)
    }

    @Test(arguments: [(0, 7), (3, 4), (6, 1)])
    func countdownUsesPastDaysWithMeasurements(count: Int, remaining: Int) {
        let history = (0..<count).map { DailyMetrics(day: String($0), hrv: 50) }
        let baseline = RecoveryBaseline(history: history + [DailyMetrics(day: "sleep only", sleepMinutes: 440)])
        #expect(baseline.emptyMessage(for: nil) == "データがたまるまであと\(remaining)日")
    }

    @Test func countdownUsesTheSameMeasurementAsToday() {
        let history = (1...6).map { DailyMetrics(day: String($0), hrv: 50) }
            + [DailyMetrics(day: "7", restingHeartRate: 60)]
        let baseline = RecoveryBaseline(history: history)
        let heartOnly = DailyMetrics(day: "today", restingHeartRate: 60)
        let both = DailyMetrics(day: "today", hrv: 50, restingHeartRate: 60)
        #expect(baseline.emptyMessage(for: heartOnly) == "データがたまるまであと6日")
        #expect(baseline.emptyMessage(for: both) == "データがたまるまであと1日")
    }

    @Test func completeBaselineDistinguishesMissingAndAvailableScores() {
        let history = (1...7).map { DailyMetrics(day: String($0), restingHeartRate: 60) }
        let baseline = RecoveryBaseline(history: history)
        var today = DailyMetrics(day: "today", restingHeartRate: 58)
        today.recoveryScore = ConditionEstimator.recoveryScore(today: today, history: history)
        #expect(baseline.emptyMessage(for: today) == nil)
        #expect(baseline.emptyMessage(for: nil) == "今日の記録を待っています")
    }

    @Test func countdownUsesTheEstimatorsRecentHistoryWindow() {
        let old = (1...7).map { DailyMetrics(day: String($0), hrv: 50) }
        let recent = (1...28).map { DailyMetrics(day: String($0 + 7), respiratoryRate: 16) }
        #expect(RecoveryBaseline(history: old + recent).emptyMessage(for: nil) == "データがたまるまであと7日")
    }

    @Test func recoveryRowCountsOnlyDaysBeforeToday() throws {
        let calendar = Calendar(identifier: .gregorian)
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 7)))
        let rows = (1...8).map { DailyMetrics(day: "2026-12-0\($0)", hrv: 50) }
        let metrics = MetricBuilder.metrics(from: rows, openTaskCount: 0, now: now, calendar: calendar)
        #expect(metrics.first { $0.id == "回復" }?.emptyMessage == "データがたまるまであと1日")
        #expect(metrics.filter { $0.emptyMessage != nil }.count == 1)
    }
}
