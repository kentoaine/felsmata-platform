import CallKit
import ElevenLabs
import Foundation
import Testing
@testable import FELSMATA

private let tokyo: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
    return calendar
}()

private func at(_ hour: Int, _ minute: Int = 0, day: Int = 7) -> Date {
    tokyo.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)) ?? .distantPast
}

struct GregorianDayTests {
    @Test(arguments: [Calendar.Identifier.japanese, .buddhist, .gregorian])
    func recordKeysAndPlanComparisonsUseGregorianYears(identifier: Calendar.Identifier) throws {
        var calendar = Calendar(identifier: identifier)
        calendar.timeZone = tokyo.timeZone
        let midnight = at(0)
        #expect(Timestamp.day(midnight, calendar: calendar) == "2026-12-07")
        #expect(Timestamp.date(day: "2026-12-07", calendar: calendar) == midnight)
        #expect(Timestamp.planDay(at(3, 59), calendar: calendar) == "2026-12-06")
        #expect(Timestamp.planDay(at(4), calendar: calendar) == "2026-12-07")
        #expect(Timeline.shouldReplaceTimeline(with: [], planDate: "2026-12-07", now: midnight, calendar: calendar))
        let nights = SleepNights.summarize([
            SleepSegment(stage: .core, start: at(23, day: 6), end: at(7), sourceID: "a")
        ], now: at(8), calendar: calendar)
        #expect(nights.first?.day == "2026-12-07")
        var stored = ["2026-12-07": DailyMetrics(day: "2026-12-07", sleepMinutes: 480)]
        HRVSample.record([HRVSample(end: at(7), value: 50, sourceID: "a")], in: &stored, now: at(8), calendar: calendar)
        #expect(stored.count == 1)
        #expect(stored["2026-12-07"]?.sleepMinutes == 480)
        #expect(stored["2026-12-07"]?.hrv == 50)
        calendar.timeZone = .gmt
        #expect(Timestamp.day(midnight, calendar: calendar) == "2026-12-06")
        #expect(Timestamp.planDay(at(4)) == "2026-12-07")
    }

    @Test func gregorianDevicesKeepExistingLocalRecordKeys() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        for date in [at(0), at(4), at(23, 59), try #require(Timestamp.parse("2024-02-29T09:00:00Z"))] {
            let parts = calendar.dateComponents([.year, .month, .day], from: date)
            let stored = String(format: "%04d-%02d-%02d", try #require(parts.year), try #require(parts.month), try #require(parts.day))
            #expect(Timestamp.day(date) == stored)
            #expect(Timestamp.date(day: stored) == calendar.startOfDay(for: date))
        }
    }
}

struct ActivationRefreshTests {
    @Test func sameDayRefreshRequiresMoreThanFiveMinutes() {
        let lastRefresh = at(12)
        let fiveMinutesLater = at(12, 5)
        #expect(!AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: fiveMinutesLater, calendar: tokyo))
        #expect(AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: fiveMinutesLater.addingTimeInterval(1), calendar: tokyo))
    }

    @Test func refreshesAcrossMidnightAfterFourMinutes() {
        #expect(AppModel.shouldRefreshOnActivation(lastRefresh: at(23, 58), now: at(0, 2, day: 8), calendar: tokyo))
    }

    @Test @MainActor func coalescesDayChangeAndActivationWhileRefreshing() async {
        let refresh = LifecycleRefresh()
        var starts = 0
        let midnight = at(0, day: 8)
        let later = midnight.addingTimeInterval(301)
        let first = refresh.start(.dayChanged, now: midnight) { starts += 1 }
        let second = refresh.start(.activation, now: later) { starts += 1 }
        #expect(first != nil && first == second)
        await second?.value
        #expect(starts == 1)
        await refresh.start(.dayChanged, now: midnight) { starts += 1 }?.value
        await refresh.start(.activation, now: later) { starts += 1 }?.value
        #expect(starts == 2)
    }
}

struct SleepAndScheduleTests {
    @Test func overlappingSleepRecordsAreCountedOnce() {
        let nights = SleepNights.summarize([
            SleepSegment(stage: .core, start: at(23, day: 6), end: at(7), sourceID: "a"),
            SleepSegment(stage: .core, start: at(0), end: at(6), sourceID: "a"),
            SleepSegment(stage: .deep, start: at(1), end: at(2), sourceID: "a"),
        ], calendar: tokyo)
        #expect(nights.count == 1)
        #expect(nights.first?.day == "2026-12-07")
        #expect(nights.first?.asleepMinutes == 480)
        #expect(nights.first?.deepMinutes == 60)
        #expect(nights.first?.remMinutes == nil)
    }

    @Test func shortNapsAreNotNights() {
        let nap = SleepSegment(stage: .core, start: at(14), end: at(14, 40), sourceID: "a")
        #expect(SleepNights.summarize([nap], calendar: tokyo).isEmpty)
    }

    @Test func scheduleLoadMergesOverlappingEvents() {
        let load = ScheduleLoad.measure(events: [
            BusyInterval(start: at(10), end: at(12), title: "a"),
            BusyInterval(start: at(11), end: at(13), title: "b"),
        ], awakeFrom: at(8), awakeTo: at(0, day: 8), lateFrom: at(21))
        #expect(load == ScheduleLoad(fixedMinutes: 180, freeMinutes: 780, longestFreeMinutes: 660, eventCount: 2,
                                     lateEventCount: 0, longestBusyMinutes: 180))
    }

    @Test func scheduleLoadJoinsShortGapsAndCountsLateEvents() {
        let load = ScheduleLoad.measure(events: [
            BusyInterval(start: at(9), end: at(10), title: "a"),
            BusyInterval(start: at(10, 10), end: at(11), title: "b"),
            BusyInterval(start: at(11, 15), end: at(12), title: "c"),
            BusyInterval(start: at(20, 30), end: at(21, 30), title: "d"),
        ], awakeFrom: at(8), awakeTo: at(0, day: 8), lateFrom: at(21))
        #expect(load.longestBusyMinutes == 120)
        #expect(load.lateEventCount == 1)
        #expect(load.eventCount == 4)
    }
}

struct TimelineTests {
    private func plan(events: [BusyInterval] = [], blocks: [PlanBlock] = [], bedtime: Date = at(23, 30)) -> DayPlanDTO {
        DayPlanDTO(date: "2026-12-07", level: "steady", blocks: blocks, events: events,
                   windDownAt: at(22), bedtimeAt: bedtime, sleepDebtMinutes: 0)
    }

    private func block(_ kind: String, from start: Date, to end: Date) -> PlanBlock {
        PlanBlock(kind: kind, start: start.timeIntervalSince1970 * 1000, end: end.timeIntervalSince1970 * 1000,
                  taskId: nil, stepId: nil, title: kind)
    }

    @Test func dayRangeFollowsLocalMidnightsAcrossDST() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
        let start = try #require(Timestamp.parse("2026-03-08T08:00:00Z"))
        let end = try #require(Timestamp.parse("2026-03-09T07:00:00Z"))
        let day = Timeline.dayRange(containing: end.addingTimeInterval(-60), calendar: calendar)
        #expect(day == (start..<end))
    }

    @Test func eventsClipToTodayAtBothMidnights() {
        let day = Timeline.dayRange(containing: at(12), calendar: tokyo)
        #expect(day == (at(0)..<at(0, day: 8)))
        let midnight = BusyInterval(start: at(0), end: at(1), title: "当日開始")
        let meeting = BusyInterval(start: at(10), end: at(11), title: "打ち合わせ")
        let events = [
            BusyInterval(start: at(23, day: 6), end: at(0), title: "前日終了"),
            BusyInterval(start: at(23, day: 6), end: at(1), title: "前日から"),
            midnight, meeting,
            BusyInterval(start: at(23), end: at(1, day: 8), title: "翌日まで"),
            BusyInterval(start: at(0, day: 8), end: at(1, day: 8), title: "翌日開始"),
        ]
        #expect(Timeline.events(events, in: day) == [
            BusyInterval(start: at(0), end: at(1), title: "前日から"),
            midnight, meeting,
            BusyInterval(start: at(23), end: at(0, day: 8), title: "翌日まで"),
        ])
    }

    @Test func zeroDurationEventsUseTheirStartDay() {
        let day = Timeline.dayRange(containing: at(12), calendar: tokyo)
        let midnight = BusyInterval(start: at(0), end: at(0), title: "当日0時")
        let morning = BusyInterval(start: at(10), end: at(10), title: "当日10時")
        let tomorrow = BusyInterval(start: at(0, day: 8), end: at(0, day: 8), title: "翌日0時")
        #expect(Timeline.events([midnight, morning, tomorrow], in: day) == [midnight, morning])
    }

    @Test func slotsShowOnlyTodaysEventsAndBlocks() {
        let events = [
            BusyInterval(start: at(23, day: 6), end: at(1), title: "前日から"),
            BusyInterval(start: at(23), end: at(1, day: 8), title: "翌日まで"),
            BusyInterval(start: at(9, day: 8), end: at(10, day: 8), title: "明日の予定"),
        ]
        let blocks = [
            block("focus", from: at(10), to: at(10, 25)),
            block("rest", from: at(12), to: at(12, 15)),
            block("focus", from: at(10, day: 8), to: at(10, 25, day: 8)),
            block("rest", from: at(12, day: 8), to: at(12, 15, day: 8)),
        ]
        let slots = Timeline.slots(plan: plan(events: events, blocks: blocks), tasks: [], now: at(0, 30), calendar: tokyo)
        #expect(slots == [
            Slot(time: "0:00", kind: .fixed, name: "前日から", state: .current),
            Slot(time: "10:00", kind: .task, name: "focus"),
            Slot(time: "12:00", kind: .rest, name: "休憩"),
            Slot(time: "23:00", kind: .fixed, name: "翌日まで"),
            Slot(time: "23:30", kind: .sleep, name: "就寝"),
        ])
    }

    @Test func slotsOmitFiveMinuteRestButKeepFiveMinuteFocus() {
        let blocks = [
            block("rest", from: at(23, 45, day: 6), to: at(0, 5)),
            block("focus", from: at(23, 55), to: at(0, 20, day: 8)),
        ]
        let slots = Timeline.slots(plan: plan(blocks: blocks, bedtime: at(0, day: 8)), tasks: [], now: at(12), calendar: tokyo)
        #expect(slots == [
            Slot(time: "23:55", kind: .task, name: "focus"),
            Slot(time: "0:00", kind: .sleep, name: "就寝"),
        ])
    }

    @Test(arguments: [10, 15])
    func slotsShowOvernightRestWithAtLeastTenVisibleMinutes(_ minutes: Int) {
        let rest = block("rest", from: at(23, 50, day: 6), to: at(0, minutes))
        let slots = Timeline.slots(plan: plan(blocks: [rest]), tasks: [], now: at(12), calendar: tokyo)
        #expect(slots.first == Slot(time: "0:00", kind: .rest, name: "休憩", state: .past))
    }

    @Test(arguments: [0, 1])
    func slotsEndWithThePlansOvernightBedtime(_ hour: Int) {
        let event = BusyInterval(start: at(23), end: at(23, 30), title: "夜の予定")
        let night = plan(events: [event], bedtime: at(hour, day: 8))
        let slots = Timeline.slots(plan: night, tasks: [], now: at(22), calendar: tokyo)
        #expect(slots == [
            Slot(time: "23:00", kind: .fixed, name: "夜の予定"),
            Slot(time: "\(hour):00", kind: .sleep, name: "就寝"),
        ])
    }

    @Test func slotsClipTheSamePlanAgainAtMidnight() {
        let afternoon = BusyInterval(start: at(15), end: at(16), title: "午後の予定")
        let focus = block("focus", from: at(23, 45), to: at(0, 15, day: 8))
        let night = plan(events: [afternoon], blocks: [focus], bedtime: at(1, day: 8))
        let sleep = Slot(time: "1:00", kind: .sleep, name: "就寝")
        let beforeMidnight = Timeline.slots(plan: night, tasks: [], now: at(23, 59), calendar: tokyo)
        #expect(beforeMidnight == [
            Slot(time: "15:00", kind: .fixed, name: "午後の予定", state: .past),
            Slot(time: "23:45", kind: .task, name: "focus", state: .current),
            sleep,
        ])
        let atMidnight = Timeline.slots(plan: night, tasks: [], now: at(0, day: 8), calendar: tokyo)
        #expect(atMidnight == [Slot(time: "0:00", kind: .task, name: "focus", state: .current), sleep])
    }

    @Test func timelineKeepsExistingRowsOnlyForAnEmptyPlanFromAnotherDate() {
        let now = at(0, day: 8)
        let previousNight = plan(bedtime: at(23, 30))
        let empty = Timeline.slots(plan: previousNight, tasks: [], now: now, calendar: tokyo)
        #expect(empty.isEmpty)
        #expect(!Timeline.shouldReplaceTimeline(with: empty, planDate: previousNight.date, now: now, calendar: tokyo))
        #expect(Timeline.shouldReplaceTimeline(with: empty, planDate: "2026-12-08", now: now, calendar: tokyo))

        let midnightBedtime = plan(bedtime: now)
        let slots = Timeline.slots(plan: midnightBedtime, tasks: [], now: now, calendar: tokyo)
        #expect(slots == [Slot(time: "0:00", kind: .sleep, name: "就寝")])
        #expect(Timeline.shouldReplaceTimeline(with: slots, planDate: midnightBedtime.date, now: now, calendar: tokyo))
    }

    @Test func nextEventReturnsTheFirstFutureStartAcrossMidnight() {
        let now = at(23)
        let ongoing = BusyInterval(start: at(22, 45), end: at(23, 30), title: "進行中")
        let startingNow = BusyInterval(start: now, end: at(23, 45), title: "今開始")
        let afterMidnight = BusyInterval(start: at(0, 15, day: 8), end: at(1, day: 8), title: "明日未明")
        #expect(Timeline.nextEvent(in: [ongoing, startingNow], now: now) == nil)
        #expect(Timeline.nextEvent(in: [ongoing, startingNow, afterMidnight], now: now) == afterMidnight)
    }
}

struct CallPlanningTests {
    private let profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 450,
                                     morningCallMinutes: 480, eveningCallMinutes: 1320, metricSources: MetricSources(), onboardedAt: nil)

    private func missed(hour: Int, count: Int, place: PlaceLabel? = nil) -> [CallOutcome] {
        (1...count).map { CallOutcome(id: nil, at: at(hour, day: $0), kind: "checkin", response: .timedOut, place: place) }
    }

    private func rules(_ events: [BusyInterval], timing: CallTiming = CallTiming(), place: PlaceReading? = nil) -> CallRules {
        CallPlanner.rules(profile: profile, events: events, now: at(7), timing: timing, currentPlace: place, calendar: tokyo)
    }

    @Test func sendsTheSettingsAndOnlyTheTimesOfEvents() throws {
        let sent = rules([BusyInterval(start: at(10), end: at(11), title: "授業"), BusyInterval(start: at(5), end: at(6), title: "済んだ予定")])
        #expect(sent == CallRules(timeZone: "Asia/Tokyo", morningMinutes: 480, eveningMinutes: 1320, bedtimeMinutes: 1440,
                                  busy: [CallRules.Span(start: at(10), end: at(11))], checkinAfter: [at(11)],
                                  wakeMinutesByWeekday: Array(repeating: 450, count: 7), aiConsent: false))
        let json = String(decoding: try APIClient.encoder.encode(sent), as: UTF8.self)
        #expect(!json.contains("授業"))
    }

    @Test func turnedOffCallsAreSentAsNull() throws {
        var off = profile
        off.morningCallMinutes = nil
        let sent = CallPlanner.rules(profile: off, events: [], now: at(7), timing: CallTiming(), currentPlace: nil, calendar: tokyo)
        let json = String(decoding: try APIClient.encoder.encode(sent), as: UTF8.self)
        #expect(json.contains(#""morningMinutes":null"#))
    }

    @Test func shortEventsAreNotCheckInCandidates() {
        #expect(rules([BusyInterval(start: at(10), end: at(10, 20), title: "a")]).checkinAfter.isEmpty)
    }

    @Test func avoidsHoursThatAreRarelyAnswered() {
        let timing = CallTiming(outcomes: missed(hour: 11, count: 3), now: at(7), calendar: tokyo)
        #expect(rules([BusyInterval(start: at(10), end: at(11), title: "授業")], timing: timing).checkinAfter.isEmpty)
    }

    @Test func twoMissesAreNotEnoughToAvoidAnHour() {
        let timing = CallTiming(outcomes: missed(hour: 11, count: 2), now: at(7), calendar: tokyo)
        #expect(timing.score(at: at(11, 5), place: nil) >= CallTiming.threshold)
    }

    @Test func holdsBackWhileInAPlaceWhereCallsAreMissed() {
        let place = PlaceReading(label: .work, measuredAt: at(7))
        let timing = CallTiming(outcomes: missed(hour: 15, count: 3, place: .work), now: at(7), calendar: tokyo)
        #expect(timing.score(at: at(7, 30), place: .work) < CallTiming.threshold)
        #expect(timing.score(at: at(7, 30), place: .home) >= CallTiming.threshold)
        let sent = rules([BusyInterval(start: at(6, 10), end: at(7, 20), title: "移動")], timing: timing, place: place)
        #expect(sent.checkinAfter.isEmpty)
        #expect(sent.busy.count == 1)
    }
}
