import Foundation
import Testing
@testable import FELSMATA

/// ブッチングの余裕スコア v5 の共通ベクトル（worker/test/fixtures/team-score.json）に相当するもの。
/// 睡眠の不足の積み重ねが効かないよう、目安の睡眠時間はふだんと同じにしてある。
private func nights(_ minutes: Double, count: Int = 7) -> [DailyMetrics] {
    (1...count).reversed().map { DailyMetrics(day: EaseSignal.dayString($0, before: "2026-12-07"), sleepMinutes: minutes) }
}

private func recoveryDays(hrv: Double? = nil, heart: Double? = nil, count: Int = 28) -> [DailyMetrics] {
    (1...count).map { DailyMetrics(day: EaseSignal.dayString(29 - $0, before: "2026-12-07"), hrv: hrv, restingHeartRate: heart) }
}

private func schedule(count: Int, busyMinutes: Double, late: Int, blockMinutes: Double) -> DailyMetrics {
    DailyMetrics(day: "2026-12-07", fixedMinutes: busyMinutes, eventCount: count, lateEventCount: late, longestBusyMinutes: blockMinutes)
}

struct ConditionEstimatorVectorTests {
    @Test func allMissing() {
        let estimate = ConditionEstimator.estimate(today: DailyMetrics(day: "2026-12-07"), history: [], sleepNeedMinutes: 450)
        #expect(estimate.score == nil)
        #expect(estimate.level == nil)
        #expect(estimate.headline == nil)
        #expect(estimate.axes.map(\.status) == [.none, .none, .none])
    }

    @Test func usualHealthAndAnEmptyCalendar() {
        var today = schedule(count: 0, busyMinutes: 0, late: 0, blockMinutes: 0)
        today.sleepMinutes = 420
        today.hrv = 50
        today.restingHeartRate = 60
        let history = recoveryDays(hrv: 50, heart: 60, count: 21) + nights(420)
        let estimate = ConditionEstimator.estimate(today: today, history: history, sleepNeedMinutes: 420)
        #expect(estimate.axes.map(\.score) == [60, 60, 100])
        #expect(estimate.score == 72)
        #expect(estimate.level == "good")
        #expect(estimate.schedule.basis == "今日の予定はなし")
        #expect(estimate.headline == "予定にゆとりがある")
    }

    @Test(arguments: [
        (420.0, 360.0, 40, AxisBand.low, "ふだん（7:00）より60分短い"),
        (420.0, 480.0, 80, AxisBand.high, "ふだん（7:00）より60分長い"),
        (420.0, 430.0, 63, AxisBand.mid, "ふだん（7:00）並み"),
        (300.0, 300.0, 40, AxisBand.low, "6時間の目安より60分短い"),
        (300.0, 330.0, 50, AxisBand.mid, "6時間の目安より30分短い"),
    ])
    func sleepAgainstTheUsualNight(usual: Double, slept: Double, score: Int, band: AxisBand, basis: String) {
        let axis = ConditionEstimator.sleepAxis(today: DailyMetrics(day: "2026-12-07", sleepMinutes: slept), history: nights(usual),
                                                needMinutes: usual)
        #expect(axis.score == score)
        #expect(axis.band == band)
        #expect(axis.basis == basis)
    }

    @Test func sleepDebtLowersAUsualNight() {
        let axis = ConditionEstimator.sleepAxis(today: DailyMetrics(day: "2026-12-07", sleepMinutes: 360), history: nights(360),
                                                needMinutes: 450)
        #expect(axis.score == 50)
        #expect(axis.basis == "ふだん（6:00）並み。この1週間は目安の7:30に平均90分届いていない")
    }

    @Test(arguments: [(0, 3), (2, 1)])
    func sleepNeedsThreeNightsBeforeComparing(count: Int, remaining: Int) {
        let history = count == 0 ? [] : nights(420, count: count)
        let axis = ConditionEstimator.sleepAxis(today: DailyMetrics(day: "2026-12-07", sleepMinutes: 300), history: history, needMinutes: 420)
        #expect(axis.status == .learning(remainingDays: remaining))
        #expect(axis.score == nil)
    }

    @Test func sleepWaitsForTonightInsteadOfReusingYesterday() {
        let axis = ConditionEstimator.sleepAxis(today: DailyMetrics(day: "2026-12-07"), history: nights(420), needMinutes: 420)
        #expect(axis.status == .waiting)
    }

    @Test func gapsDoNotExtendTheBaselineOrCountTodayAndFutureDays() {
        let today = DailyMetrics(day: "2026-12-07", sleepMinutes: 330, hrv: 25, restingHeartRate: 75)
        let old = (29...35).map { DailyMetrics(day: EaseSignal.dayString($0, before: today.day),
                                             sleepMinutes: 450, hrv: 55, restingHeartRate: 55) }
        let rows = old + [today, DailyMetrics(day: "2026-12-08", sleepMinutes: 450, hrv: 55, restingHeartRate: 55)]
        let estimate = ConditionEstimator.estimate(today: today, history: rows, sleepNeedMinutes: 450)
        #expect(estimate.sleep.status == .learning(remainingDays: 3))
        #expect(estimate.recovery.status == .learning(remainingDays: 7))
        #expect(estimate.score == nil)
    }

    @Test func theFirstDayOfEachWindowStillCounts() {
        let today = DailyMetrics(day: "2026-12-07", sleepMinutes: 420, hrv: 50)
        let history = [28, 24, 18, 10, 7, 4, 1].map { offset in
            DailyMetrics(day: EaseSignal.dayString(offset, before: today.day), sleepMinutes: 420, hrv: 50)
        }
        let estimate = ConditionEstimator.estimate(today: today, history: history, sleepNeedMinutes: 420)
        #expect(estimate.sleep.score == 60 && estimate.recovery.score == 60)
    }

    @Test func oldHighScoresCannotLowerTodaysUsualLevel() {
        let today = DailyMetrics(day: "2026-12-07", sleepMinutes: 420)
        let old = (29...35).map { DailyMetrics(day: EaseSignal.dayString($0, before: today.day), score: 90) }
        let estimate = ConditionEstimator.estimate(today: today, history: old + nights(420), sleepNeedMinutes: 420)
        #expect(estimate.score == 60 && estimate.level == "steady")
    }

    @Test func unchangedLowHRVIsNeutral() {
        let axis = ConditionEstimator.recoveryAxis(today: DailyMetrics(day: "2026-12-07", hrv: 20), history: recoveryDays(hrv: 20))
        #expect(axis.score == 60)
        #expect(axis.band == .mid)
        #expect(axis.basis == "HRVはふだん並み")
    }

    @Test func lowerHRVAndHigherHeartRateLowerRecovery() {
        let history = (1...28).map { DailyMetrics(day: EaseSignal.dayString($0, before: "2026-12-07"),
                                                hrv: $0 % 2 == 0 ? 45 : 55, restingHeartRate: $0 % 2 == 0 ? 58 : 62) }
        let axis = ConditionEstimator.recoveryAxis(today: DailyMetrics(day: "2026-12-07", hrv: 40, restingHeartRate: 65), history: history)
        #expect(axis.band == .low)
        #expect(axis.basis == "HRVはふだんより20%低い、安静時心拍はふだんより5拍多い")
        let usual = ConditionEstimator.recoveryAxis(today: DailyMetrics(day: "2026-12-07", hrv: 50, restingHeartRate: 60), history: history)
        #expect(usual.band == .mid)
    }

    @Test func busySchedule() {
        let axis = ConditionEstimator.scheduleAxis(schedule(count: 6, busyMinutes: 300, late: 1, blockMinutes: 180))
        #expect(axis.score == 24)
        #expect(axis.band == .low)
        #expect(axis.word == "ゆとりほぼなし")
        #expect(axis.basis == "予定6件・計5:00・21時以降1件・続けて3:00")
    }

    @Test func missingAxisIsReweighted() {
        var today = schedule(count: 4, busyMinutes: 120, late: 0, blockMinutes: 60)
        today.sleepMinutes = 300
        let estimate = ConditionEstimator.estimate(today: today, history: nights(420), sleepNeedMinutes: 420)
        #expect(estimate.sleep.score == 20)
        #expect(estimate.recovery.score == nil)
        #expect(estimate.schedule.score == 80)
        #expect(estimate.score == 48)
        #expect(estimate.headline == "睡眠が短め")
    }

    @Test func clampedZero() {
        var today = schedule(count: 20, busyMinutes: 720, late: 3, blockMinutes: 720)
        today.sleepMinutes = 120
        let estimate = ConditionEstimator.estimate(today: today, history: nights(480), sleepNeedMinutes: 480)
        #expect(estimate.score == 0)
        #expect(estimate.level == "low")
        #expect(estimate.headline == "睡眠が短め、予定のゆとりがほぼない")
    }

    @Test func anEmptyCalendarAloneNeverGivesALevel() {
        let estimate = ConditionEstimator.estimate(today: schedule(count: 0, busyMinutes: 0, late: 0, blockMinutes: 0),
                                                   history: nights(420), sleepNeedMinutes: 420)
        #expect(estimate.score == nil && estimate.level == nil && estimate.headline == nil)
        #expect(estimate.schedule.score == 100)
        #expect(estimate.sleep.status == .waiting)
        #expect(ConditionInput(estimate) == nil)
    }

    @Test(arguments: [
        (ConditionAxis.Kind.sleep, 70, AxisBand.high), (.sleep, 69, .mid), (.sleep, 50, .mid), (.sleep, 49, .low),
        (.recovery, 70, .high), (.recovery, 50, .mid), (.recovery, 49, .low),
        (.schedule, 70, .high), (.schedule, 40, .mid), (.schedule, 39, .low),
    ])
    func bandBoundaries(kind: ConditionAxis.Kind, score: Int, band: AxisBand) {
        #expect(ConditionAxis.band(kind, score: score) == band)
    }

    @Test func levelIsRelativeOnceThereIsABaseline() {
        #expect(ConditionEstimator.level(score: 39, pastScores: []) == "low")
        #expect(ConditionEstimator.level(score: 60, pastScores: []) == "steady")
        #expect(ConditionEstimator.level(score: 70, pastScores: []) == "good")
        let highBaseline = Array(repeating: 80, count: 10)
        #expect(ConditionEstimator.level(score: 60, pastScores: highBaseline) == "low")
        #expect(ConditionEstimator.level(score: 80, pastScores: highBaseline) == "steady")
        #expect(ConditionEstimator.level(score: 90, pastScores: highBaseline) == "good")
    }

    @Test func uploadCarriesBandsButNoMeasurements() throws {
        var today = schedule(count: 4, busyMinutes: 120, late: 0, blockMinutes: 60)
        today.sleepMinutes = 300
        today.hrv = 42
        let input = try #require(ConditionInput(ConditionEstimator.estimate(today: today, history: nights(420), sleepNeedMinutes: 420)))
        let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any])
        #expect(Set(body.keys) == ["score", "level", "sleepScore", "recoveryScore", "scheduleScore", "sleepBand", "recoveryBand", "scheduleBand"])
        #expect(body["sleepBand"] as? String == "low")
        #expect(body["recoveryBand"] is NSNull)
    }
}

/// backend/rhythm/fixtures/condition-drivers.json をサーバーのテストと共有する。
struct ConditionDriverVectorTests {
    private struct Vector: Decodable {
        let name: String
        let axes: [String: String?]
        let expected: Expected

        struct Expected: Decodable {
            let direction: String
            let axes: [String]
        }
    }

    @Test func driversMatchTheServerVectors() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "backend/rhythm/fixtures/condition-drivers.json")
        let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: url))
        #expect(vectors.count >= 9)
        for vector in vectors {
            var bands: [ConditionAxis.Kind: AxisBand] = [:]
            for (key, value) in vector.axes {
                if let kind = ConditionAxis.Kind(rawValue: key), let band = value.flatMap(AxisBand.init) { bands[kind] = band }
            }
            let drivers = ConditionDrivers(bands: bands)
            #expect(drivers.direction.rawValue == vector.expected.direction, "\(vector.name)")
            #expect(drivers.axes.map(\.rawValue) == vector.expected.axes, "\(vector.name)")
        }
    }

    @Test(arguments: [
        ("low", "どの軸も大きくは外れていないが、全体に少し低め"),
        ("steady", "大きく外れた軸はなし"),
        ("good", "どの軸も大きくは外れていないが、全体に少し高め"),
    ])
    func levelHeadlineWhenNoAxisStandsOut(level: String, headline: String) {
        #expect(ConditionDrivers(bands: [.sleep: .mid]).headline(level: level) == headline)
    }
}
