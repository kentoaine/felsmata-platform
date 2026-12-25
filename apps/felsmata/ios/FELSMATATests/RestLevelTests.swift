import Foundation
import Testing
@testable import FELSMATA

struct RestLevelTests {
    private let day = "2026-12-11"

    private func night(_ offset: Int, _ minutes: Double?) -> DailyMetrics {
        DailyMetrics(day: EaseSignal.dayString(offset, before: day), sleepMinutes: minutes)
    }

    private func judge(_ slept: Double?, before: [Double]) -> RestLevel {
        RestLevel.judge(metrics: before.enumerated().map { night($0.offset + 1, $0.element) } + [night(0, slept)], day: day)
    }

    @Test(arguments: [(421.0, RestLevel.usual), (420, .short), (361, .short), (360, .veryShort), (270, .veryShort), (600, .usual)])
    func comparesWithTheUsualNight(slept: Double, expected: RestLevel) {
        #expect(judge(slept, before: [480, 480, 480]) == expected)
    }

    @Test func aShortUsualNightIsComparedWithSixHours() {
        #expect(judge(301, before: [300, 300, 300]) == .usual)
        #expect(judge(300, before: [300, 300, 300]) == .short)
        #expect(judge(240, before: [300, 300, 300]) == .veryShort)
    }

    @MainActor @Test func sampleSleepBelongsToTheSameTokyoMorningAsThePlan() throws {
        let scene = SampleScene.short
        let now = scene.now(on: try #require(Timestamp.parse("2026-12-31T16:30:00Z")))
        let rows = scene.metrics(now: now, days: 60)
        let morning = try #require(rows.last)
        let wake = try #require(Store.dayStart(rows, now: now))
        #expect(morning.day == "2027-01-01")
        #expect(Timestamp.planDay(wake) == morning.day)
        #expect(rows.dropLast().last?.day == "2026-12-31")
        #expect([RestLevel.short, .veryShort].contains(RestLevel.judge(metrics: rows, day: morning.day)))
    }

    @Test func usesTheMedianOfTheSevenNightsBefore() {
        #expect(judge(400, before: [450, 450, 450, 450, 900, 900, 900]) == .usual)
        let old = (8...12).map { night($0, 600) }
        #expect(RestLevel.judge(metrics: old + [night(0, 400)], day: day) == .unknown)
    }

    @Test func missingNightOrBaselineIsUnknown() {
        #expect(judge(nil, before: [480, 480, 480]) == .unknown)
        #expect(judge(300, before: [480, 480]) == .unknown)
        #expect(RestLevel.judge(metrics: [], day: day) == .unknown)
        for invalid in [-1, 0, Double.nan, .infinity] { #expect(judge(invalid, before: [480, 480, 480]) == .unknown) }
    }

    @Test func easingFoldsIntoShortOnlyWhenTheNightIsKnown() {
        #expect(RestLevel.usual.easing(true) == .short)
        #expect(RestLevel.unknown.easing(true) == .unknown)
        #expect(RestLevel.short.easing(true) == .short)
        #expect(RestLevel.veryShort.easing(true) == .veryShort)
        #expect(RestLevel.unknown.easing(false) == .unknown)
    }

    @MainActor @Test func dayStartIsRoundedDownToHalfAnHour() throws {
        let now = try #require(Timestamp.parse("2026-12-11T09:00:00+09:00"))
        func start(_ wake: String) -> Date? {
            Store.dayStart([DailyMetrics(day: day, sleepEnd: Timestamp.parse(wake))], now: now)
        }
        #expect(start("2026-12-11T07:29:00+09:00") == Timestamp.parse("2026-12-11T07:00:00+09:00"))
        #expect(start("2026-12-11T07:30:00+09:00") == Timestamp.parse("2026-12-11T07:30:00+09:00"))
        #expect(start("2026-12-11T09:10:00+09:00") == nil)
        #expect(start("2026-12-10T22:00:00+09:00") == nil)
    }
}

struct CapacityReadingTests {
    private let now = Date(timeIntervalSince1970: 1_797_000_000)

    private func reading(_ sleep: RestLevel, shared: RestLevel? = nil, feeling: DayReplies.Feeling? = nil, bands: [Int] = [3, 1],
                         restKnown: Bool = true) -> CapacityReading {
        let start = now.timeIntervalSince1970 * 1000
        let spans = bands.enumerated().map {
            DayDecision.Span(start: start + Double($0.offset) * 3_600_000, end: start + Double($0.offset + 1) * 3_600_000, band: $0.element)
        }
        return CapacityReading(sleep: sleep, shared: shared ?? sleep, feeling: feeling, lighterUntil: nil,
                               decision: DayDecision(bands: spans, restKnown: restKnown), now: now)
    }

    @Test func wordSaysWhatWasSeenAndThatThePlanIsLighter() {
        #expect(reading(.usual).word == "ふだんどおり")
        #expect(reading(.short).word == "睡眠短め・控えめ")
        #expect(reading(.unknown).word == "記録なし・控えめ")
        #expect(reading(.unknown, bands: []).word == "記録なし")
        #expect(reading(.short, feeling: .good).word == "元気")
        #expect(reading(.usual, feeling: .tired(at: now)).word == "疲れた・控えめ")
        #expect(reading(.usual, bands: [1, 0]).word == "このあとは軽め")
    }

    @Test func aDayEasedForAnotherReasonNeverSaysWhy() {
        let eased = reading(.usual, shared: .short)
        #expect(eased.word == "控えめの日")
        #expect(eased.sleepWord == "ふだんどおり")
        for line in eased.changes { #expect(!line.contains("睡眠") && !line.contains("周期")) }
    }

    @Test func separatesLearningFromMissingRecordsAndEstimatesFromWork() {
        var state = reading(.unknown, restKnown: false)
        state.hasSleepRecord = true
        state.decision?.limitMinutes = 90
        state.decision?.usedMinutes = 50
        #expect(state.word == "比較の準備中・控えめ")
        #expect(state.sleepWord == "比較の準備中")
        #expect(state.changes == ["睡眠を比較できるまで、控えめに見積もり", "今日の作業量の目安は1時間30分", "実績とこのあとの予定で50分"])
    }

    @Test func changesFollowTheDecisionOnly() {
        #expect(reading(.usual).changes == ["ふだんどおりの組み方"])
        #expect(reading(.short, bands: [2, 1]).changes == ["重い作業は1回25分まで"])
        #expect(reading(.unknown, bands: [1, 1], restKnown: false).changes == ["睡眠の記録がないので、控えめに見積もり", "このあとは軽い作業が中心"])
        #expect(reading(.usual, feeling: .tired(at: now)).changes.first?.hasSuffix("までは軽い作業が中心") == true)
        #expect(reading(.short, bands: []).changes == ["いまの計画には、まだ反映していません"])
    }
}
