import Foundation
import Testing
@testable import FELSMATA

struct RecoveryComparisonTests {
    private let calendar = Timestamp.planCalendar
    private let morning = Timestamp.parse("2026-12-17T08:00:00+09:00") ?? .distantPast

    private func sample(_ daysAgo: Int, _ minute: Int, _ value: Double) -> HRVSample {
        let offset = minute - 480 - 1440 * daysAgo
        return HRVSample(end: morning.addingTimeInterval(Double(offset * 60)), value: value, sourceID: "a")
    }

    private func read(nights: Double, daytime: Double?, recent: Double?, time: Date) throws -> (DailyMetrics, [DailyMetrics]) {
        var all: [HRVSample] = []
        var rows: [String: DailyMetrics] = [:]
        for offset in 0...8 {
            let date = sample(offset, 480, 48).end
            let day = Timestamp.day(date, calendar: calendar)
            rows[day] = DailyMetrics(day: day, sleepStart: sample(offset, -70, 48).end, sleepEnd: sample(offset, 360, 48).end)
            let value = offset == 0 ? nights : 60
            all += [sample(offset, 150, value), sample(offset, 310, value)]
            if offset > 0, let daytime { all.append(sample(offset, 750, daytime)) }
        }
        if let recent { all += [sample(0, 730, recent), sample(0, 755, recent)] }
        HRVSample.record(all, in: &rows, now: time, calendar: calendar)
        let sorted = rows.values.sorted { $0.day < $1.day }
        return (try #require(sorted.last), Array(sorted.dropLast()))
    }

    @Test func theMorningUsesTheLastNightAcrossThePlanningBoundary() throws {
        let (row, history) = try read(nights: 45, daytime: 20, recent: nil, time: morning)
        let result = ConditionEstimator.recoveryAxis(today: row, history: history, now: morning)
        #expect(result.band == .low)
        #expect(result.basis?.contains("直近") == false)
    }

    @Test func anOrdinaryAfternoonIsComparedWithPreviousAfternoons() throws {
        let now = morning.addingTimeInterval(5 * 3600)
        let (row, history) = try read(nights: 60, daytime: 30, recent: 30, time: now)
        let current = ConditionEstimator.recoveryAxis(today: row, history: history, now: now)
        #expect(current.band == .mid)
        #expect(current.basis?.contains("直近") == true)
    }

    @Test func aShortLivedChangeDoesNotLowerTheDailyScoreOrOutlastItsWindow() throws {
        let now = morning.addingTimeInterval(5 * 3600)
        let (row, history) = try read(nights: 60, daytime: 45, recent: 25, time: now)
        let daily = ConditionEstimator.recoveryAxis(today: row, history: history)
        #expect(daily.band == .mid)
        #expect(ConditionEstimator.recoveryAxis(today: row, history: history, now: now).band == .low)
        #expect(ConditionEstimator.recoveryAxis(today: row, history: history, now: now.addingTimeInterval(5401)) == daily)
    }

    @Test func onlyNightHistoryCannotConfirmADaytimeChange() throws {
        let now = morning.addingTimeInterval(5 * 3600)
        let (row, history) = try read(nights: 60, daytime: nil, recent: 25, time: now)
        let result = ConditionEstimator.recoveryAxis(today: row, history: history, now: now)
        #expect(result.band == .mid)
        #expect(result.basis?.contains("直近") == false)
    }
}
