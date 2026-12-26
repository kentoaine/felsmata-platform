import Foundation
import Testing
@testable import FELSMATA

struct LifeBlockScheduleTests {
    private func at(_ hour: Int, _ minute: Int = 0, day: Int = 7) -> Date {
        Timestamp.planCalendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)) ?? .distantPast
    }

    @Test func weeklyOvernightBlocksFollowStartWeekdayAndFourAMBoundary() {
        let block = LifeBlock(kind: .experiment, schedule: .weekly(weekdays: [1, 2], startMinute: 23 * 60, endMinute: 5 * 60))
        let monday = [
            BusyInterval(start: at(4), end: at(5), title: "", noTaskOnly: true),
            BusyInterval(start: at(23), end: at(4, day: 8), title: "", noTaskOnly: true),
        ]
        #expect(LifeBlockSchedule.plan(calendarEvents: [], blocks: [block], now: at(12)).events == monday)
        #expect(LifeBlockSchedule.plan(calendarEvents: [], blocks: [block], now: at(3, 59, day: 8)).events == monday)

        let tuesday = [BusyInterval(start: at(4, day: 8), end: at(5, day: 8), title: "", noTaskOnly: true)]
        #expect(LifeBlockSchedule.plan(calendarEvents: [], blocks: [block], now: at(4, day: 8)).events == tuesday)
        #expect(LifeBlockSchedule.plan(calendarEvents: [], blocks: [block], now: at(4, day: 9)).events.isEmpty)
    }

    @Test func oneOffBlocksAreClippedToThePlanDayWithoutTouchingAdjacentDays() {
        let schedules: [LifeBlock.Schedule] = [
            .once(start: at(2), end: at(4)),
            .once(start: at(3), end: at(5, day: 8)),
            .once(start: at(4, day: 8), end: at(7, day: 8)),
        ]
        let blocks = schedules.map { LifeBlock(kind: .other, schedule: $0) }
        let result = LifeBlockSchedule.plan(calendarEvents: [], blocks: blocks, now: at(4))
        #expect(result.events == [BusyInterval(start: at(4), end: at(4, day: 8), title: "", noTaskOnly: true)])
    }

    @Test func planRequestMarksOnlyLifeBlocksAndKeepsTheirNamesLocal() throws {
        let calendar = ["予定", ""].map { BusyInterval(start: at(9), end: at(10), title: $0) }
        let schedule = LifeBlock.Schedule.once(start: at(9).addingTimeInterval(0.75), end: at(10).addingTimeInterval(0.25))
        let blocks = [
            LifeBlock(kind: .coreTime, name: "コアタイム", schedule: schedule),
            LifeBlock(kind: .other, name: "端末の名前", blocksCalls: false, schedule: schedule),
        ]
        let result = LifeBlockSchedule.plan(calendarEvents: calendar, blocks: blocks, now: at(7))
        #expect(result.events == calendar + [BusyInterval(start: at(9), end: at(10), title: "", noTaskOnly: true)])
        #expect(result.localBlocks == [.init(blockID: blocks[1].id, schedule: schedule, start: at(9), end: at(10))])
        let input = DayInput(now: at(7), events: result.events)
        let json = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
        let events = try #require(json["events"] as? [[String: Any]])
        #expect(events.allSatisfy { $0["title"] == nil })
        #expect(events.map { $0["noTaskOnly"] as? Bool } == [nil, nil, true])
        #expect(events.prefix(2).allSatisfy { Set($0.keys) == ["start", "end"] })
        #expect(events.last.map { Set($0.keys) } == ["start", "end", "noTaskOnly"])
    }

    @Test(arguments: [(59, 1), (60, 0), (61, 0)])
    func planKeepsCalendarEventsFirstAtSixty(calendarCount: Int, includedBlocks: Int) {
        let events = (0..<calendarCount).map { BusyInterval(start: at(11), end: at(12), title: "予定\($0)") }
        let blocks = [9, 8].map { LifeBlock(kind: .other, schedule: .once(start: at($0), end: at($0 + 1))) }
        let result = LifeBlockSchedule.plan(calendarEvents: events, blocks: blocks, now: at(7))
        #expect(result.events.count == 60)
        #expect(result.events.prefix(min(calendarCount, 60)) == events.prefix(60))
        #expect(result.localBlocks.count == includedBlocks)
        if includedBlocks == 1 {
            #expect(result.events.last == BusyInterval(start: at(8), end: at(9), title: "", noTaskOnly: true))
        }
    }

    @Test func coreTimeStaysOutOfPlanEventsAndAddsOnlySelectedTimesToCallBusy() throws {
        let daily = LifeBlock(kind: .coreTime, name: "通話を休む時間",
                              schedule: .weekly(weekdays: Set(1...7), startMinute: 11 * 60, endMinute: 13 * 60))
        let coreWithCalls = LifeBlock(kind: .coreTime, blocksCalls: false, schedule: .once(start: at(14), end: at(15)))
        let tasksOnly = LifeBlock(kind: .other, blocksCalls: false, schedule: .once(start: at(15), end: at(16)))
        let event = BusyInterval(start: at(17), end: at(18), title: "予定")
        let profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 450,
                                 morningCallMinutes: nil, eveningCallMinutes: 1320, metricSources: MetricSources())
        let blocks = [daily, coreWithCalls, tasksOnly]
        let plan = LifeBlockSchedule.plan(calendarEvents: [event], blocks: blocks, now: at(12))
        #expect(plan.events == [event, BusyInterval(start: at(15), end: at(16), title: "", noTaskOnly: true)])
        let rules = CallPlanner.rules(profile: profile, events: [event], now: at(12), timing: CallTiming(), currentPlace: nil,
                                      calendar: Timestamp.planCalendar, lifeBlocks: blocks)

        let fullDays = (8...13).map { CallRules.Span(start: at(11, day: $0), end: at(13, day: $0)) }
        let expected = [CallRules.Span(start: at(12), end: at(13))] +
            fullDays + [CallRules.Span(start: at(11, day: 14), end: at(12, day: 14))]
        #expect(rules.busy == [CallRules.Span(start: at(17), end: at(18))])
        #expect(rules.avoidCalls == expected)
        #expect(rules.checkinAfter == [event.end])

        let json = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(rules)) as? [String: Any])
        #expect(Set(json.keys) == ["timeZone", "morningMinutes", "eveningMinutes", "bedtimeMinutes", "busy", "avoidCalls", "checkinAfter", "wakeMinutesByWeekday", "aiConsent"])
        #expect(json["morningMinutes"] is NSNull)
        for key in ["busy", "avoidCalls"] {
            let spans = try #require(json[key] as? [[String: String]])
            #expect(spans.allSatisfy { Set($0.keys) == ["start", "end"] })
        }
    }

    private func eventBlock(_ rule: LifeBlock.EventWindow) -> LifeBlock {
        LifeBlock(kind: .other, name: "端末だけの名前", blocksCalls: false, schedule: .event(rule))
    }

    @Test func matchesOnlyTheSpecifiedAnchorHoursAndDaysAndDoesNotChangeCalls() throws {
        let before = eventBlock(.init(direction: .before, minutes: 30, weekdays: [2], startMinute: 540, endMinute: 720))
        let after = eventBlock(.init(direction: .after, minutes: 10, startMinute: 720, endMinute: 780))
        let events = [(8, 9), (9, 10), (11, 12), (12, 13)].map { start, end in
            BusyInterval(start: at(start), end: at(end), title: "端末の予定")
        }
        let results = LifeBlockSchedule.plan(calendarEvents: events, blocks: [before, after], now: at(7))
        #expect(results.events == events + [
            BusyInterval(start: at(8, 30), end: at(9), title: "", noTaskOnly: true),
            BusyInterval(start: at(10, 30), end: at(11), title: "", noTaskOnly: true),
            BusyInterval(start: at(12), end: at(12, 10), title: "", noTaskOnly: true),
        ])
        let tomorrow = BusyInterval(start: at(9, day: 8), end: at(11, day: 8), title: "")
        let otherDay = LifeBlockSchedule.plan(calendarEvents: [tomorrow], blocks: [before, after], now: tomorrow.start)
        #expect(otherDay.events == [tomorrow])
        let call = LifeBlockSchedule.callBusy(calendarEvents: events, blocks: [before, after], now: at(7))
        #expect(call.busy == events.map { CallRules.Span(start: $0.start, end: $0.end) })
        #expect(call.avoidCalls.isEmpty)
        let day = DayInput(now: at(7), events: results.events)
        let text = String(decoding: try APIClient.encoder.encode(day), as: UTF8.self)
        for key in ["端末", "title", "location", "place", "direction", "weekdays"] { #expect(!text.contains(key)) }
    }

    @Test func eventWindowsCrossMidnightAndUseTheWeekdayOfTheWindowStart() {
        let rule = LifeBlock.EventWindow(direction: .before, minutes: 90, weekdays: [2], startMinute: 1320, endMinute: 60)
        let block = eventBlock(rule)
        let events = [at(0, 15, day: 8), at(1, day: 8), at(23, day: 8)].map {
            BusyInterval(start: $0, end: $0.addingTimeInterval(1800), title: "")
        }
        let spans = LifeBlockSchedule.occurrences(of: [block], in: at(4)..<at(4, day: 9), calendarEvents: events)
        #expect(spans == [.init(blockID: block.id, schedule: block.schedule, start: at(22, 45), end: at(0, 15, day: 8))])
        let invalid = [BusyInterval(start: at(23), end: at(23), title: ""),
                       BusyInterval(start: at(23), end: at(23, 20), title: "", noTaskOnly: true)]
        #expect(LifeBlockSchedule.occurrences(of: [block], in: at(4)..<at(4, day: 8), calendarEvents: invalid).isEmpty)
    }

    @Test func bothSidesOfTheFourAMCutoffReachTheRightPlan() throws {
        let blocks = [eventBlock(.init(direction: .before, minutes: 30)), eventBlock(.init(direction: .after, minutes: 45))]
        let start = at(4, day: 8)
        let events = [BusyInterval(start: at(3, day: 8), end: at(3, 45, day: 8), title: "前日"),
                      BusyInterval(start: at(4, 10, day: 8), end: at(5, day: 8), title: "翌日")]
        let today = LifeBlockSchedule.plan(calendarEvents: [events[0]], blocks: blocks, now: at(9)) { from, to in
            #expect(from == at(3, 15) && to == at(4, 30, day: 8))
            return events
        }
        #expect(today.localBlocks.map(\.start) == [at(2, 30, day: 8), at(3, 40, day: 8), at(3, 45, day: 8)])
        #expect(today.localBlocks.map(\.end) == [at(3, day: 8), start, start])
        let future = FutureBusy.window(now: at(9))
        let range = LifeBlockSchedule.eventRange(for: future, blocks: blocks)
        #expect(range == at(3, 15, day: 8)..<future.upperBound.addingTimeInterval(30 * 60))
        let later = BusyInterval(start: future.upperBound.addingTimeInterval(20 * 60),
                                 end: future.upperBound.addingTimeInterval(60 * 60), title: "範囲外")
        let input = FutureBusy.input(calendarEvents: events + [later], blocks: blocks, now: at(9))
        #expect(input.busy == [
            .init(start: at(4, 10, day: 8), end: at(5, day: 8)),
            .init(start: start, end: at(4, 10, day: 8), noTaskOnly: true),
            .init(start: start, end: at(4, 30, day: 8), noTaskOnly: true),
            .init(start: at(5, day: 8), end: at(5, 45, day: 8), noTaskOnly: true),
            .init(start: future.upperBound.addingTimeInterval(-10 * 60), end: future.upperBound, noTaskOnly: true),
        ])
        let text = String(decoding: try APIClient.encoder.encode(input), as: UTF8.self)
        #expect(!text.contains("翌日") && !text.contains("端末") && !text.contains("範囲外"))
    }

    @Test func eventWindowsSurviveLocalStorageAndDeletionRestoresTheOriginalIntervals() throws {
        let database = try LocalDatabase(path: nil)
        let block = eventBlock(.init(direction: .after, minutes: 20, weekdays: [2, 3], startMinute: 600, endMinute: 750))
        try database.save(block)
        let loaded = try database.lifeBlocks()
        #expect(loaded == [block])
        #expect(block.schedule.summary == "予定の後 20分　月・火　10:00–12:30")
        #expect(LifeBlockDraft(block: block).block == block)
        let events = [7, 8].map { BusyInterval(start: at(9, day: $0), end: at(10, day: $0), title: "") }
        #expect(LifeBlockSchedule.plan(calendarEvents: events, blocks: loaded, now: at(8)).localBlocks.count == 1)
        #expect(FutureBusy.input(calendarEvents: events, blocks: loaded, now: at(8)).busy.count == 2)
        try database.removeLifeBlock(id: block.id)
        let remaining = try database.lifeBlocks()
        #expect(LifeBlockSchedule.plan(calendarEvents: events, blocks: remaining, now: at(8)).events == events)
        #expect(FutureBusy.input(calendarEvents: events, blocks: remaining, now: at(8)).busy == [
            .init(start: events[1].start, end: events[1].end),
        ])
    }

    @Test func eventRulesRejectInvalidConditionsBeforeSavingOrChangingThePlan() throws {
        let database = try LocalDatabase(path: nil)
        let event = BusyInterval(start: at(10), end: at(11), title: "")
        let invalid: [LifeBlock.EventWindow] = [
            .init(direction: .before, minutes: 9), .init(direction: .after, minutes: 91),
            .init(direction: .before, minutes: 30, weekdays: []), .init(direction: .after, minutes: 30, weekdays: [0, 8]),
            .init(direction: .before, minutes: 20, startMinute: 0), .init(direction: .after, minutes: 20, endMinute: 720),
            .init(direction: .before, minutes: 10, startMinute: 60, endMinute: 60),
            .init(direction: .after, minutes: 90, startMinute: -1, endMinute: 1440),
        ]
        let wrongFlags = LifeBlock(kind: .other, schedule: .event(.init(direction: .before, minutes: 30)))
        for block in invalid.map(eventBlock) + [wrongFlags] {
            #expect(!block.isValid)
            #expect(throws: LifeSettingsError.invalidSchedule) { try database.save(block) }
            #expect(LifeBlockSchedule.plan(calendarEvents: [event], blocks: [block], now: at(7)).events == [event])
        }
    }

    @Test(arguments: [399, 400, 401])
    func callBusyStaysWithinFourHundred(calendarCount: Int) {
        let events = Array(repeating: BusyInterval(start: at(8), end: at(9), title: ""), count: calendarCount)
        let blocks = [14, 15].map { LifeBlock(kind: .other, schedule: .once(start: at($0), end: at($0 + 1))) }
        let times = LifeBlockSchedule.callBusy(calendarEvents: events, blocks: blocks, now: at(7))
        #expect(times.busy.count == min(calendarCount, 400))
        #expect(times.busy.allSatisfy { $0 == CallRules.Span(start: at(8), end: at(9)) })
        #expect(times.avoidCalls == [CallRules.Span(start: at(14), end: at(16))])
    }
}
