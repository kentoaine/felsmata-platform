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

    @Test func planDayUsesTheWorkersTokyoCalendar() throws {
        let now = try #require(Timestamp.parse("2026-12-06T19:00:00Z"))
        #expect(Timestamp.planCalendar.identifier == .gregorian)
        #expect(Timestamp.planCalendar.timeZone.identifier == "Asia/Tokyo")
        #expect(Timestamp.planDay(now) == "2026-12-07")
    }

    private let estimate = ConditionEstimate(score: 70, level: "steady", sleep: .judged(.sleep, score: 70, basis: nil),
                                             recovery: ConditionAxis(kind: .recovery, status: .none),
                                             schedule: .judged(.schedule, score: 70, basis: nil))
    private let scheduleOnly = ConditionEstimate(score: 70, level: "steady", sleep: ConditionAxis(kind: .sleep, status: .waiting),
                                                 recovery: ConditionAxis(kind: .recovery, status: .none),
                                                 schedule: .judged(.schedule, score: 70, basis: nil))

    @Test func firstLaunchAtOneInTokyoDoesNotUploadToThePreviousDay() throws {
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let now = try #require(Timestamp.parse("2026-12-07T01:00:00+09:00"))
        #expect(ConditionUpload.pending(at: now, metricsTimeZone: tokyo, estimate: estimate, lastSent: nil) == nil)
    }

    @Test func uploadPreservesThePreviousDayUntilFour() throws {
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let afternoon = try #require(Timestamp.parse("2026-12-06T14:00:00+09:00"))
        let lastSent = try #require(ConditionUpload.pending(at: afternoon, metricsTimeZone: tokyo, estimate: estimate, lastSent: nil))
        #expect(lastSent.planDay == "2026-12-06")

        let halfPastMidnight = try #require(Timestamp.parse("2026-12-07T00:30:00+09:00"))
        #expect(ConditionUpload.pending(at: halfPastMidnight, metricsTimeZone: tokyo, estimate: scheduleOnly, lastSent: lastSent) == nil)
        let beforeFour = try #require(Timestamp.parse("2026-12-07T03:59:00+09:00"))
        #expect(ConditionUpload.pending(at: beforeFour, metricsTimeZone: tokyo, estimate: estimate, lastSent: lastSent) == nil)

        let four = try #require(Timestamp.parse("2026-12-07T04:00:00+09:00"))
        let next = try #require(ConditionUpload.pending(at: four, metricsTimeZone: tokyo, estimate: estimate, lastSent: lastSent))
        #expect(next.planDay == "2026-12-07")
        #expect(next.input == lastSent.input)
    }

    @Test func sameDayUploadRequiresAChangedEstimate() throws {
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let now = try #require(Timestamp.parse("2026-12-07T11:00:00+09:00"))
        let lastSent = try #require(ConditionUpload.pending(at: now, metricsTimeZone: tokyo, estimate: estimate, lastSent: nil))
        #expect(ConditionUpload.pending(at: now, metricsTimeZone: tokyo, estimate: estimate, lastSent: lastSent) == nil)
        #expect(ConditionUpload.pending(at: now, metricsTimeZone: tokyo, estimate: nil, lastSent: lastSent) == nil)
        let changed = try #require(ConditionUpload.pending(at: now, metricsTimeZone: tokyo, estimate: scheduleOnly, lastSent: lastSent))
        #expect(changed.planDay == lastSent.planDay)
        #expect(changed.input == ConditionInput(scheduleOnly))
    }

    @Test @MainActor func failedUploadRetriesTheSameEstimateUntilItSucceeds() async throws {
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let now = try #require(Timestamp.parse("2026-12-07T11:00:00+09:00"))
        var lastSent: ConditionUpload?
        func pending() -> ConditionUpload? {
            ConditionUpload.pending(at: now, metricsTimeZone: tokyo, estimate: estimate, lastSent: lastSent)
        }

        let first = try #require(pending())
        let url = try #require(URL(string: "https://example.invalid"))
        var api = APIClient(baseURL: url, accessToken: { "" }, transport: { _ in throw APIClient.Failure.offline })
        await #expect(throws: APIClient.Failure.offline) {
            try await first.send(using: api) { lastSent = $0 }
        }
        #expect(lastSent == nil)

        let retry = try #require(pending())
        #expect(retry == first)
        let success = try #require(HTTPURLResponse(url: url, statusCode: 204, httpVersion: nil, headerFields: nil))
        api.transport = { _ in (Data(), success) }
        try await retry.send(using: api) { lastSent = $0 }
        #expect(lastSent == retry)
        #expect(pending() == nil)
    }

    @Test(arguments: ["2026-12-07T00:30:00+09:00", "2026-12-07T04:00:00+09:00"])
    func losAngelesMetricsFromThePreviousDateAreNotUploaded(timestamp: String) throws {
        let now = try #require(Timestamp.parse(timestamp))
        let losAngeles = try #require(TimeZone(identifier: "America/Los_Angeles"))
        #expect(ConditionUpload.pending(at: now, metricsTimeZone: losAngeles, estimate: scheduleOnly, lastSent: nil) == nil)
    }

    private let day = "2026-12-07"

    @Test(arguments: [(0, 7), (3, 4), (6, 1)])
    func countdownUsesPastDaysWithMeasurements(count: Int, remaining: Int) {
        let history = (0..<count).map { DailyMetrics(day: EaseSignal.dayString($0 + 2, before: day), hrv: 50) }
            + [DailyMetrics(day: EaseSignal.dayString(1, before: day), sleepMinutes: 440)]
        let axis = ConditionEstimator.recoveryAxis(today: DailyMetrics(day: day, hrv: 50), history: history)
        #expect(axis.pendingMessage == "データがたまるまであと\(remaining)日")
    }

    @Test func countdownUsesTheSameMeasurementAsToday() {
        let history = (2...7).map { DailyMetrics(day: EaseSignal.dayString($0, before: day), hrv: 50) }
            + [DailyMetrics(day: EaseSignal.dayString(1, before: day), restingHeartRate: 60)]
        let heartOnly = DailyMetrics(day: day, restingHeartRate: 60)
        let both = DailyMetrics(day: day, hrv: 50, restingHeartRate: 60)
        #expect(ConditionEstimator.recoveryAxis(today: heartOnly, history: history).status == .learning(remainingDays: 6))
        #expect(ConditionEstimator.recoveryAxis(today: both, history: history).status == .learning(remainingDays: 1))
    }

    @Test func missingTodayWaitsInsteadOfReusingYesterday() {
        let history = (1...7).map { DailyMetrics(day: EaseSignal.dayString($0, before: day), restingHeartRate: 60) }
        let waiting = ConditionEstimator.recoveryAxis(today: DailyMetrics(day: day), history: history)
        #expect(waiting.status == .waiting)
        #expect(waiting.pendingMessage == "今日の記録を待っています")
        #expect(ConditionEstimator.recoveryAxis(today: DailyMetrics(day: day), history: []).status == .none)
        #expect(ConditionEstimator.recoveryAxis(today: DailyMetrics(day: day, restingHeartRate: 58), history: history).score != nil)
    }

    @Test func countdownUsesTheEstimatorsRecentHistoryWindow() {
        let old = (29...35).reversed().map { DailyMetrics(day: EaseSignal.dayString($0, before: day), hrv: 50) }
        let recent = (1...28).reversed().map { DailyMetrics(day: EaseSignal.dayString($0, before: day), respiratoryRate: 16) }
        let axis = ConditionEstimator.recoveryAxis(today: DailyMetrics(day: day, hrv: 50), history: old + recent)
        #expect(axis.status == .learning(remainingDays: 7))
    }

    @Test func metricRowsCarryTheAxisWordAndBasis() throws {
        let calendar = Calendar(identifier: .gregorian)
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 8)))
        let rows = (1...8).map { DailyMetrics(day: "2026-12-0\($0)", sleepMinutes: $0 == 8 ? 360 : 420, hrv: 50) }
        let condition = ConditionEstimator.estimate(today: rows[7], history: Array(rows.prefix(7)), sleepNeedMinutes: 420)
        let metrics = MetricBuilder.metrics(from: rows, condition: condition, openTaskCount: 0, now: now, calendar: calendar)
        let sleep = try #require(metrics.first { $0.id == "睡眠" })
        #expect(sleep.axis?.word == "短め")
        #expect(sleep.axis?.basis == "ふだん（7:00）より60分短い")
        #expect(metrics.first { $0.id == "回復" }?.axis?.pendingMessage == nil)
        #expect(metrics.first { $0.id == "予定" }?.axis?.pendingMessage == "カレンダーが連携されていません")
    }
}
