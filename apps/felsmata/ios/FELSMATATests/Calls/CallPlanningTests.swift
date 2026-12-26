import Foundation
import Testing
@testable import FELSMATA

struct CallPlanningTests {
    private let profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 450,
                                     morningCallMinutes: 480, eveningCallMinutes: 1320, metricSources: MetricSources(), onboardedAt: nil)

    private func missed(hour: Int, count: Int, place: PlaceLabel? = nil) -> [CallOutcome] {
        (1...count).map { CallOutcome(id: nil, at: TestDay.at(hour, day: $0), kind: "checkin", response: .timedOut, place: place) }
    }

    private func rules(_ events: [BusyInterval], timing: CallTiming = CallTiming(), place: PlaceReading? = nil) -> CallRules {
        CallPlanner.rules(profile: profile, events: events, now: TestDay.at(7), timing: timing, currentPlace: place, calendar: TestDay.tokyo)
    }

    @Test func sendsTheSettingsAndOnlyTheTimesOfEvents() throws {
        let sent = rules([BusyInterval(start: TestDay.at(10), end: TestDay.at(11), title: "授業"), BusyInterval(start: TestDay.at(5), end: TestDay.at(6), title: "済んだ予定")])
        #expect(sent == CallRules(timeZone: "Asia/Tokyo", morningMinutes: 480, eveningMinutes: 1320, bedtimeMinutes: 1440,
                                  busy: [CallRules.Span(start: TestDay.at(10), end: TestDay.at(11))], checkinAfter: [TestDay.at(11)],
                                  wakeMinutesByWeekday: Array(repeating: 450, count: 7), aiConsent: false))
        let json = String(decoding: try APIClient.encoder.encode(sent), as: UTF8.self)
        #expect(!json.contains("授業"))
    }

    @Test func turnedOffCallsAreSentAsNull() throws {
        var off = profile
        off.morningCallMinutes = nil
        let sent = CallPlanner.rules(profile: off, events: [], now: TestDay.at(7), timing: CallTiming(), currentPlace: nil, calendar: TestDay.tokyo)
        let json = String(decoding: try APIClient.encoder.encode(sent), as: UTF8.self)
        #expect(json.contains(#""morningMinutes":null"#))
    }

    @Test func shortEventsAreNotCheckInCandidates() {
        #expect(rules([BusyInterval(start: TestDay.at(10), end: TestDay.at(10, 20), title: "a")]).checkinAfter.isEmpty)
    }

    @Test func avoidsHoursThatAreRarelyAnswered() {
        let timing = CallTiming(outcomes: missed(hour: 11, count: 3), now: TestDay.at(7), calendar: TestDay.tokyo)
        #expect(rules([BusyInterval(start: TestDay.at(10), end: TestDay.at(11), title: "授業")], timing: timing).checkinAfter.isEmpty)
    }

    @Test func twoMissesAreNotEnoughToAvoidAnHour() {
        let timing = CallTiming(outcomes: missed(hour: 11, count: 2), now: TestDay.at(7), calendar: TestDay.tokyo)
        #expect(timing.score(at: TestDay.at(11, 5), place: nil) >= CallTiming.threshold)
    }

    @Test func holdsBackWhileInAPlaceWhereCallsAreMissed() {
        let place = PlaceReading(label: .work, measuredAt: TestDay.at(7))
        let timing = CallTiming(outcomes: missed(hour: 15, count: 3, place: .work), now: TestDay.at(7), calendar: TestDay.tokyo)
        #expect(timing.score(at: TestDay.at(7, 30), place: .work) < CallTiming.threshold)
        #expect(timing.score(at: TestDay.at(7, 30), place: .home) >= CallTiming.threshold)
        let sent = rules([BusyInterval(start: TestDay.at(6, 10), end: TestDay.at(7, 20), title: "移動")], timing: timing, place: place)
        #expect(sent.checkinAfter.isEmpty)
        #expect(sent.busy.count == 1)
    }
}
