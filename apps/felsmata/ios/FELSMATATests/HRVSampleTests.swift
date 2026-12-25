import Foundation
import Testing
@testable import FELSMATA

struct HRVSampleTests {
    private let calendar = Timestamp.planCalendar
    private let now = Timestamp.parse("2026-12-17T12:00:00+09:00") ?? .distantPast
    private var day: String { Timestamp.planDay(now) }

    private func sample(_ minutesAgo: Int, _ value: Double, source: String = "watch") -> HRVSample {
        HRVSample(end: now.addingTimeInterval(-60 * Double(minutesAgo)), value: value, sourceID: source)
    }

    private var baseline: [HRVSample] {
        (1...7).map { sample(1440 * $0, 50) }
    }

    private func metrics(_ samples: [HRVSample]) -> [DailyMetrics] {
        var rows: [String: DailyMetrics] = [:]
        HRVSample.record(samples, in: &rows, now: now, calendar: calendar)
        return MetricMerge.merge(apple: Array(rows.values), oura: [], sources: MetricSources())
    }

    private func estimate(_ rows: [DailyMetrics], at time: Date? = nil) throws -> ConditionEstimate {
        let today = try #require(rows.first { $0.day == day })
        return ConditionEstimator.estimate(today: today, history: rows.filter { $0.day < day },
                                           sleepNeedMinutes: 450, now: time ?? now)
    }

    @Test func repeatedChangesReachTheExistingRecoveryBandWithoutChangingTheDailyAverage() throws {
        let samples = baseline + [sample(180, 90), sample(20, 30), sample(5, 30)]
        let rows = metrics(samples.reversed())
        #expect(rows == metrics(samples))
        #expect(rows.last?.hrv == 50)
        #expect(rows.dropLast().allSatisfy { $0.recentHRV.isEmpty })
        let current = try estimate(rows)
        #expect(current.recovery.band == .low)
        #expect(current.recovery.basis?.contains("直近のHRV") == true)
        let input = try #require(ConditionInput(current))
        let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any])
        #expect(body["recoveryBand"] as? String == "low")
        #expect(Set(body.keys) == ["score", "level", "sleepScore", "recoveryScore", "scheduleScore", "sleepBand", "recoveryBand", "scheduleBand"])
        #expect(try estimate(rows, at: now.addingTimeInterval(CapacityReading.tiredSpan)).recovery.status == .waiting)
    }

    @Test func aSingleChangeDoesNotReverseAConfirmedBand() throws {
        let stable = baseline + [sample(40, 50), sample(30, 50)]
        let drop = stable + [sample(20, 30)]
        #expect(try estimate(metrics(drop)).recovery.band == .mid)
        let sustained = drop + [sample(15, 30)]
        #expect(try estimate(metrics(sustained)).recovery.band == .low)
        #expect(try estimate(metrics(sustained + [sample(10, 50)])).recovery.band == .low)
        #expect(try estimate(metrics(sustained + [sample(10, 50), sample(5, 50)])).recovery.band == .mid)
    }

    @Test func incompleteOrUnreliableMeasurementsCannotSetALowBand() throws {
        let low = sample(5, 30)
        var overlapping = sample(4, 30)
        overlapping.start = low.end.addingTimeInterval(-10)
        let cases = [
            [], [low], [low, low], [low, overlapping], [low, sample(6, 50)], [low, sample(6, 30, source: "other")],
            [low, sample(-1, 30)], [low, sample(120, 30)], [low, sample(1445, 30)],
            [low, sample(6, 0), sample(7, -5), sample(8, .nan), sample(9, .infinity)]
        ]
        for extra in cases {
            let result = try estimate(metrics(baseline + extra))
            #expect(result.recovery.status == .waiting)
            #expect(result.score == nil)
        }
    }

    @Test func conflictingValuesAtOneTimeCannotCompleteTheBaseline() throws {
        let duplicate = sample(1440, 30)
        let rows = metrics(baseline + [duplicate, sample(5, 30), sample(10, 30)])
        #expect(try estimate(rows).recovery.status == .learning(remainingDays: 1))
    }

    @Test func anOlderDeviceAndAnUnattributedRecordDoNotCompleteANewBaseline() throws {
        let other = (1...6).map { sample(1440 * $0, 50, source: "other") }
        let fresh = [sample(5, 30, source: "other"), sample(10, 30, source: "other")]
        var rows = metrics(other + [sample(1440 * 7, 50)] + fresh)
        rows.append(DailyMetrics(day: EaseSignal.dayString(8, before: day), hrv: 50))
        #expect(rows.first { $0.day == day }?.hrvSource == "apple/other")
        #expect(try estimate(rows).recovery.status == .learning(remainingDays: 1))
        let firstDay = try estimate(metrics([sample(1, 30)]))
        #expect(firstDay.recovery.status == .learning(remainingDays: 7))
        #expect(firstDay.score == nil)
    }

    @Test func aHighFrequencySecondDeviceCannotDominateTheDay() throws {
        let other = (1...20).map { sample($0, 10, source: "other") }
        let rows = metrics(baseline + other + [sample(20, 50), sample(10, 50)])
        #expect(rows.last?.hrvSource == "apple/watch")
        #expect(rows.last?.hrv == 50)
        #expect(try estimate(rows).recovery.band == .mid)
    }

    @Test func dayBoundaryAndMissingTimingDoNotTurnIntoAFreshChange() throws {
        let morning = try #require(Timestamp.parse("2026-12-17T04:15:00+09:00"))
        var crossing = sample(478, 30)
        crossing.start = sample(481, 30).end
        let early = [sample(490, 30), crossing, sample(475, 30)]
        let rows = metrics(baseline + early)
        #expect(try estimate(rows, at: morning).recovery.status == .waiting)
        var today = try #require(rows.last)
        today.recentHRV = []
        today.restingHeartRate = 60
        var history = Array(rows.dropLast())
        for index in history.indices { history[index].restingHeartRate = 60 }
        let heartOnly = ConditionEstimator.recoveryAxis(today: today, history: history, now: now)
        #expect(heartOnly.score == 60)
        #expect(heartOnly.basis?.contains("HRV") == false)
    }

    @Test func aMeasurementThatOnlyJustEndedStillNeedsAFreshStart() throws {
        var long = sample(10, 30)
        long.start = sample(120, 30).end
        let rows = metrics(baseline + [long, sample(5, 30)])
        #expect(try estimate(rows).recovery.status == .waiting)
        let boundary = metrics(baseline + [sample(90, 30), sample(5, 30)])
        #expect(try estimate(boundary).recovery.band == .low)
        #expect(try estimate(boundary, at: now.addingTimeInterval(1)).recovery.status == .waiting)
    }

    @Test func choosingOuraKeepsTheNightlyAverageAndExcludesAppleReadings() throws {
        let apple = metrics(baseline + [sample(5, 30), sample(10, 30)])
        let oura = apple.map { row in
            OuraNight(date: row.day, start: row.day + "T00:00:00+09:00", end: row.day + "T07:00:00+09:00", hrv: 45)
        }
        var sources = MetricSources()
        sources.hrv = "oura"
        let rows = MetricMerge.merge(apple: apple, oura: oura, sources: sources)
        #expect(rows.last?.hrv == 45)
        #expect(rows.last?.recentHRV.isEmpty == true)
        #expect(try estimate(rows).recovery.band == .mid)
    }
}
