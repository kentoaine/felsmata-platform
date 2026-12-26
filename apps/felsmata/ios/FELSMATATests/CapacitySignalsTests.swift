import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct CapacitySignalsTests {
    private let day = "2026-12-20"
    private var now: Date { get throws { try #require(Timestamp.parse("\(day)T11:00:00+09:00")) } }

    private func night(_ offset: Int, minutes: Double = 480, midpoint: Double = 180) throws -> DailyMetrics {
        let date = EaseSignal.dayString(offset, before: day)
        let midnight = try #require(Timestamp.date(day: date, calendar: Timestamp.planCalendar))
        let center = midnight.addingTimeInterval(midpoint * 60)
        return DailyMetrics(day: date, sleepMinutes: minutes, sleepStart: center.addingTimeInterval(-minutes * 30),
                            sleepEnd: center.addingTimeInterval(minutes * 30), sleepSource: "apple")
    }

    private func signals(_ rows: [DailyMetrics], ease: Bool = false, replies: DayReplies.Today = .init()) throws -> CapacitySignals {
        try CapacitySignals(metrics: rows, now: now, replies: replies, easeSleep: ease)
    }

    private func json<T: Encodable>(_ value: T) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(value)) as? [String: Any])
    }

    @Test func needUsesThePrevious28NightsWithLowerUpperAndSevenNightLimits() throws {
        func sleep(_ count: Int, previous: Double, last: Double) throws -> CapacitySignals.Sleep? {
            let rows = try (1...count).map { try night($0, minutes: previous) }
            return try signals(rows + [night(0, minutes: last)]).sleep
        }
        #expect(try sleep(6, previous: 540, last: 450)?.lastNight == 60)
        #expect(try sleep(7, previous: 600, last: 450)?.lastNight == 30)
        #expect(try sleep(7, previous: 360, last: 420)?.lastNight == 60)
        #expect(try sleep(50, previous: 480, last: 360)?.nights == 28)
        #expect(try sleep(50, previous: 480, last: 360)?.lastNight == 20)
        #expect(try sleep(50, previous: 480, last: 120)?.lastNight == 0)
        #expect(try sleep(50, previous: 480, last: 600)?.lastNight == 100)
    }

    @Test func debtSumsOnlyRealDeficitsAndRegularityWrapsAcrossMidnight() throws {
        var rows = try (0...28).map { try night($0, minutes: $0 <= 1 ? 360 : 480, midpoint: $0 == 0 ? 30 : -30) }
        rows[3] = try night(3, minutes: 600, midpoint: -30)
        rows[7] = try night(7, minutes: 300, midpoint: -30)
        let value = try #require(signals(rows).sleep)
        #expect(value.lastNight == 20 && value.debt == 40 && value.regularity == 50)
        #expect(try signals(rows + [rows[1], night(-1), night(29)]).sleep == value)
        rows[0].sleepSource = "oura"
        let changed = try #require(signals(rows).sleep)
        #expect(changed.nights == 0 && changed.lastNight == 30 && changed.regularity == nil)
        rows[0].sleepMinutes = .infinity
        #expect(try signals(rows).sleep == nil)
        #expect(try signals([], ease: true).sleep == nil)
    }

    private func recoveryHistory() -> [DailyMetrics] {
        (0...60).map { index in
            let delta = index == 0 ? 0.51 : (index <= 30 ? 0.3 : -0.3)
            let rate: Double = index == 0 ? 68 : (index <= 30 ? 65 : 55)
            return DailyMetrics(day: EaseSignal.dayString(index, before: day), hrv: exp(log(50.0) + delta),
                                restingHeartRate: rate, hrvSource: "apple/watch", restingHeartRateSource: "oura")
        }
    }

    @Test func recoveryUsesTheSevenDayLogMeanAndOnlyComparableDaysForEachAxis() throws {
        var rows = recoveryHistory()
        #expect(try signals(rows).recovery == CapacitySignals.Recovery(hrv: 80, restingHeartRate: 40, days: 60))
        #expect(try signals(Array(rows.prefix(28))).recovery == nil)
        #expect(try signals(Array(rows.prefix(29))).recovery?.days == 28)
        for index in 2...6 { rows[index].hrvSource = "oura" }
        #expect(try signals(rows).recovery == CapacitySignals.Recovery(hrv: nil, restingHeartRate: 40, days: 60))
        rows[6].hrvSource = rows[0].hrvSource
        #expect(try signals(rows).recovery?.days == 56)
        rows[0].hrv = .nan
        rows[0].restingHeartRateSource = "apple"
        #expect(try signals(rows).recovery == nil)
    }

    @Test func aLocalAdjustmentIsFoldedIntoSleepAndOnlyThePersonsLightenChoiceSetsEase() throws {
        let rows = try (0...28).map { try night($0) }
        let regular = try signals(rows)
        let adjusted = try signals(rows, ease: true)
        #expect(adjusted.sleep?.lastNight == 40 && regular.sleep?.lastNight == 60)
        #expect(adjusted.sleep?.debt == regular.sleep?.debt && adjusted.ease == nil)
        #expect(try json(adjusted).keys.sorted() == ["sleep", "version"])
        #expect(try json(signals([], ease: true)).keys.sorted() == ["version"])
        let time = try now
        var reply = DayReplies.Today(day: day, lighterUntil: time.addingTimeInterval(60))
        #expect(try signals([], replies: reply).ease == true)
        reply.lighterUntil = time
        #expect(try signals([], replies: reply).ease == nil)
    }

    @Test func fourLevelsIncludeOnlyAnActualAnswerTimeInThisPlanningDay() throws {
        let at = try now.addingTimeInterval(-60)
        let feelings: [DayReplies.Feeling] = [.good, .usual, .tired(at: at), .exhausted(at: at)]
        for (feeling, name) in zip(feelings, ["good", "usual", "tired", "exhausted"]) {
            var reply = DayReplies.Today(day: day, feeling: feeling, feelingAt: at)
            let value = try #require(signals([], replies: reply).subjective)
            #expect(value.at == at && value.level.rawValue == name)
            reply.feelingAt = try now.addingTimeInterval(1)
            #expect(try signals([], replies: reply).subjective == nil)
            reply.day = "2026-12-19"
            reply.feelingAt = at
            #expect(try signals([], replies: reply).subjective == nil)
        }
        #expect(try signals([], replies: .init(day: day, feeling: .good)).subjective == nil)
        let summary = PlanCapacity(level: "low", basis: ["self_tired"], missing: [], uncertain: false)
        #expect(summary.reasons(for: .exhausted(at: at)) == ["「ぐったり」と回答"])
    }

    @Test func onlyRoundedSignalsAppearAtTheTopLevelOfTheTwoRequestBodies() throws {
        let time = try now
        let rows = try recoveryHistory().enumerated().map { offset, row in
            var result = row
            let base = try night(offset, minutes: offset == 0 ? 391 : 477)
            result.sleepMinutes = base.sleepMinutes
            result.sleepStart = base.sleepStart
            result.sleepEnd = base.sleepEnd
            return result
        }
        let replies = DayReplies.Today(day: day, lighterUntil: time.addingTimeInterval(60), feeling: .good, feelingAt: time)
        var input = DayInput(now: time, events: [])
        input.capacity = try signals(rows, replies: replies)
        let call = CallStartInput(kind: .manual, day: input, localMemories: [])
        for body in try [json(input), json(call)] {
            let value = try #require(body["capacity"] as? [String: Any])
            #expect(Set(value.keys) == ["version", "sleep", "recovery", "subjective", "ease"])
            let sleep = try #require(value["sleep"] as? [String: Int])
            let recovery = try #require(value["recovery"] as? [String: Int])
            let subjective = try #require(value["subjective"] as? [String: String])
            #expect(subjective == ["level": "good", "at": Timestamp.format(time)])
            #expect(Set(sleep.keys) == ["lastNight", "regularity", "debt", "nights"])
            #expect(Set(recovery.keys) == ["hrv", "restingHeartRate", "days"])
            for (key, score) in Array(sleep) + Array(recovery) where key != "nights" && key != "days" {
                #expect((0...100).contains(score) && score.isMultiple(of: 10))
            }
        }
    }

    @Test func shippedRequestsSendTheSignalsOnlyWhereTheHealthExplanationSaysSo() throws {
        let store = try #require(SampleData.store())
        let time = try now
        store.metrics = recoveryHistory()
        store.replies.feel(.tired(at: time), now: time)
        store.replies.lighten(now: time)
        #expect(DayInput.Route.today.acceptsCapacity && DayInput.Route.call.acceptsCapacity)
        #expect(!DayInput.Route.question.acceptsCapacity)
        #expect(CapacitySignals.enabled)
        for phrase in ["今日の計画を作るときと通話を始めるとき", "10点刻み", "4段階", "「軽く」の選択", "保存しません"] {
            #expect(CapacitySignals.notice.contains(phrase))
        }
        #expect(SettingsCopy.healthUsage.contains(CapacitySignals.notice))
        #expect(SettingsCopy.planSharing.hasSuffix(CapacitySignals.notice))
        #expect(try json(store.dayInput(now: time))["capacity"] != nil)
        #expect(try json(store.callStartInput(kind: .nudge, now: time))["capacity"] != nil)
        #expect(try json(store.planRequestBody(now: time, for: .question).input)["capacity"] == nil)
    }
}
