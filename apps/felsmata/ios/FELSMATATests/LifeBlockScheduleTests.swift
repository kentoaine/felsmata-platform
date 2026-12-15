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
        let input = DayInput(now: at(7), events: result.events, sleep: [])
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
        #expect(Set(json.keys) == ["timeZone", "morningMinutes", "eveningMinutes", "bedtimeMinutes", "busy", "avoidCalls", "checkinAfter"])
        #expect(json["morningMinutes"] is NSNull)
        for key in ["busy", "avoidCalls"] {
            let spans = try #require(json[key] as? [[String: String]])
            #expect(spans.allSatisfy { Set($0.keys) == ["start", "end"] })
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
