import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct CallTimingTests {
    let calendar = Timestamp.planCalendar
    let profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                             wakeMinutes: 420, ringForCalls: true, metricSources: MetricSources())

    func at(_ hour: Int, _ minute: Int = 0, day: Int = 7) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)) ?? .distantPast
    }

    func event(_ hour: Int, _ minute: Int = 0, duration: Double = 60) -> BusyInterval {
        let end = at(hour, minute)
        return BusyInterval(start: end.addingTimeInterval(-duration * 60), end: end, title: "端末の予定")
    }

    func rules(_ events: [BusyInterval], _ history: [CallOutcome] = [], blocks: [LifeBlock] = [],
               place: PlaceReading? = nil, notifications: [EventEnd] = []) -> CallRules {
        let timing = CallTiming(outcomes: history, notifications: notifications, now: at(7), calendar: calendar)
        return CallPlanner.rules(profile: profile, events: events, now: at(7), timing: timing,
                                 currentPlace: place, calendar: calendar, lifeBlocks: blocks)
    }

    @Test(arguments: [(CallKind.morning, 8), (.evening, 21), (.nudge, 12)])
    func decliningAnotherCallDoesNotRuleOutTomorrowInTheSameBand(kind: CallKind, hour: Int) {
        let declined = CallOutcome(at: at(hour, day: 6), kind: kind.rawValue, response: .declined)
        let timing = CallTiming(outcomes: [declined], now: at(7), calendar: calendar)
        let baseline = CallTiming(now: at(7), calendar: calendar)
        #expect(timing.responses == [.declined: 1])
        #expect(timing.counts.isEmpty)
        #expect(timing.score(at: at(hour, 10), place: nil) == baseline.score(at: at(hour, 10), place: nil))
        #expect(rules([event(hour)], [declined]).checkinAfter == [at(hour)])

        var checkin = declined
        checkin.kind = CallKind.checkin.rawValue
        #expect(rules([event(hour)], [checkin]).checkinAfter.isEmpty)
    }

    @Test(arguments: [CallOutcome.Response.declined, .badTime])
    func recentRefusalStillLowersTheScoreForTwoHours(_ response: CallOutcome.Response) {
        let row = CallOutcome(at: at(7), kind: "morning", response: response)
        let older = CallOutcome(at: at(21, day: 6), kind: "evening", response: .declined)
        let timing = CallTiming(outcomes: [row, older], now: at(7), calendar: calendar)
        #expect(timing.score(at: at(8, 59), place: nil) < CallTiming.threshold)
        #expect(timing.score(at: at(9), place: nil) >= CallTiming.threshold)
        #expect(rules([event(8)], [row, older]).checkinAfter.isEmpty)
        #expect(rules([event(8, 50)], [row, older]).checkinAfter == [at(8, 50)])
    }

    @Test func missedAndAnsweredRoutineCallsDoNotTrainEventPreferences() {
        let missed = (1...3).map { CallOutcome(at: at(8, day: $0), kind: "morning", response: .timedOut, place: .work) }
        let answered = CallOutcome(at: at(21, day: 6), kind: "evening", response: .answered)
        let history = missed + [answered]
        let timing = CallTiming(outcomes: history, now: at(7), calendar: calendar)
        #expect(timing.responses == [.timedOut: 3, .answered: 1])
        #expect(timing.lastCheckin == .distantPast)
        #expect(timing.answeredBands.isEmpty)
        #expect(timing.weight(.work) == 0)
        #expect(rules([event(8), event(21)], history).checkinAfter == [at(8)])
    }

    @Test(arguments: [CallOutcome.Response.declined, .badTime])
    func singleRefusalChangesBothTimeAndPlace(_ response: CallOutcome.Response) {
        let negative = CallOutcome(at: at(10, day: 6), kind: "checkin", response: response, place: .work)
        let timing = CallTiming(outcomes: [negative], now: at(7), calendar: calendar)
        let same = timing.score(at: at(11), place: .work)
        #expect(same < 0.45)
        #expect(same < timing.score(at: at(11), place: .away))
        #expect(same < timing.score(at: at(15), place: .work))
        #expect(timing.score(at: at(15), place: .home) >= CallTiming.threshold)
        let recent = CallTiming(outcomes: [negative], now: at(13, day: 6), calendar: calendar)
        #expect(recent.score(at: at(11, day: 6), place: .work) < same)
    }

    @Test(arguments: [CallOutcome.Response.answered, .badTime])
    func repeatedAnswersStayBounded(_ response: CallOutcome.Response) {
        let rows = Array(repeating: CallOutcome(at: at(14, day: 5), kind: "checkin", response: response, place: .home), count: 400)
        let timing = CallTiming(outcomes: rows, now: at(7), calendar: calendar)
        #expect(CallTiming.Feature.allCases.allSatisfy { abs(timing.weight($0)) <= 1.4 })
        #expect(timing.counts[.home] == 400)
    }

    @Test func higherScoreWinsEvenWhenLaterAndNinetyMinutesIsInclusive() {
        let training = [CallOutcome(at: at(10, day: 5), kind: "checkin", response: .answered)]
        #expect(rules([event(8, 30), event(9, 55)], training).checkinAfter == [at(9, 55)])
        #expect(rules([event(10), event(8, 30)], training).checkinAfter == [at(10), at(8, 30)])
    }

    @Test func capsAtFourAndOnlyExploresOneUnknownBand() {
        let events = [event(8), event(10), event(13), event(15), event(17), event(20)]
        #expect(rules(events).checkinAfter == [at(8)])
        let rows = [8, 10, 13, 17, 20].map { CallOutcome(at: at($0, day: 6), kind: "checkin", response: .answered) }
        #expect(rules(events, rows).checkinAfter.count == 4)
    }

    @Test func explicitBlockWinsEvenAfterCalendarLimitAndNoDataLeavesTheDevice() throws {
        let training = [CallOutcome(at: at(8, day: 6), kind: "checkin", response: .answered, place: .home)]
        let block = LifeBlock(kind: .other, schedule: .once(start: at(7, 30), end: at(8)))
        let reading = PlaceReading(label: .home, measuredAt: at(7))
        let sent = rules(Array(repeating: event(7, 20), count: 401), training, blocks: [block], place: reading)
        #expect(sent.checkinAfter.isEmpty)
        let body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(sent)) as? [String: Any])
        #expect(Set(body.keys) == ["timeZone", "morningMinutes", "eveningMinutes", "bedtimeMinutes", "busy", "avoidCalls", "checkinAfter", "wakeMinutesByWeekday", "aiConsent"])
        let spans = try #require(body["busy"] as? [[String: String]])
        let quiet = try #require(body["avoidCalls"] as? [[String: String]])
        #expect(spans.count == 400 && quiet.count == 1)
        #expect((spans + quiet).allSatisfy { Set($0.keys) == ["start", "end"] })
    }

    @Test func belowThresholdAndShorterMeetingsGoToNotifications() {
        let rows = [CallOutcome(at: at(10, day: 6), kind: "checkin", response: .declined)]
        let events = [event(10), event(13, duration: 59)]
        #expect(rules(events, rows).checkinAfter.isEmpty)
        #expect(EventEnd.times(events: events, calls: [], profile: profile, blocks: [], now: at(7), calendar: calendar)
            == [at(10, 3), at(13, 3)])
        let notified = EventEnd(at: at(6, 59))
        #expect(rules([event(6, 56)], notifications: [notified]).checkinAfter.isEmpty)
        #expect(rules([event(6, 56)]).checkinAfter == [at(6, 56)])
    }

    @Test func replanningRespectsPreviousRingsAndLimitsUnfamiliarTimes() {
        let ringing = [CallOutcome(at: at(6, 30), kind: "checkin", response: .answered)]
        #expect(rules([event(7, 49)], ringing).checkinAfter.isEmpty)
        #expect(rules([event(7, 50)], ringing).checkinAfter == [at(7, 50)])
        #expect(rules([event(12)], ringing).checkinAfter.isEmpty)
    }

    @Test func freshPlaceAffectsOnlyTheNextHalfHourAndNeverAppearsOnWire() throws {
        let rows = [CallOutcome(at: at(12, day: 5), kind: "checkin", response: .badTime, place: .work)]
        let place = PlaceReading(label: .work, measuredAt: at(7))
        #expect(rules([event(7, 20)], rows, place: place).checkinAfter.isEmpty)
        let sent = rules([event(7, 21)], rows, place: place)
        #expect(sent.checkinAfter == [at(7, 21)])
        let wire = String(decoding: try APIClient.encoder.encode(sent), as: UTF8.self)
        #expect(!wire.contains(PlaceLabel.work.rawValue))
        #expect(!wire.contains("端末の予定"))
    }

    @Test func notificationSignalsAndResetPreservePendingWorkAndDeduplication() throws {
        let db = try LocalDatabase(path: nil)
        let added = EventEnd(at: at(10), reply: .add, pendingTitle: "確認")
        let ignored = EventEnd(at: at(11))
        try db.queue.write { db in
            try added.insert(db)
            try ignored.insert(db)
        }
        let timing = try db.callTiming(now: at(12))
        #expect(timing.replies == [.add: 1, .ignored: 1])
        #expect(timing.weight(.event) > 0)
        try db.clearCallTiming(now: at(12))
        let reset = try db.callTiming(now: at(12))
        #expect(reset.counts.isEmpty && reset.replies.isEmpty)
        #expect(reset.notifiedEnds.contains(Int(at(9, 57).timeIntervalSince1970)))
        #expect(try EventEnd.pending(in: db).first?.pendingTitle == "確認")
    }

    @Test func notificationResponsesDifferWithoutInferringAnyPlace() {
        func learned(_ reply: EventEnd.Reply) -> CallTiming {
            CallTiming(notifications: [EventEnd(at: at(10), reply: reply)], now: at(12), calendar: calendar)
        }
        #expect(learned(.call).weight(.beforeNoon) > learned(.add).weight(.beforeNoon))
        #expect(learned(.none).weight(.beforeNoon) < learned(.ignored).weight(.beforeNoon))
        #expect(learned(.call).counts[.unknown] == nil)
    }
}
