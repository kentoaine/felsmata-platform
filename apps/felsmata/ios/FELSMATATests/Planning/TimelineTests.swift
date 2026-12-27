import Foundation
import Testing
@testable import FELSMATA

struct TimelineTests {
    private func plan(events: [BusyInterval] = [], blocks: [PlanBlock] = [], bedtime: Date = TestDay.at(23, 30)) -> DayPlanDTO {
        DayPlanDTO(date: "2026-12-07", level: "steady", blocks: blocks, events: events,
                   windDownAt: TestDay.at(22), bedtimeAt: bedtime, sleepDebtMinutes: 0)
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
        let day = Timeline.dayRange(containing: TestDay.at(12), calendar: TestDay.tokyo)
        #expect(day == (TestDay.at(0)..<TestDay.at(0, day: 8)))
        let midnight = BusyInterval(start: TestDay.at(0), end: TestDay.at(1), title: "当日開始")
        let meeting = BusyInterval(start: TestDay.at(10), end: TestDay.at(11), title: "打ち合わせ")
        let events = [
            BusyInterval(start: TestDay.at(23, day: 6), end: TestDay.at(0), title: "前日終了"),
            BusyInterval(start: TestDay.at(23, day: 6), end: TestDay.at(1), title: "前日から"),
            midnight, meeting,
            BusyInterval(start: TestDay.at(23), end: TestDay.at(1, day: 8), title: "翌日まで"),
            BusyInterval(start: TestDay.at(0, day: 8), end: TestDay.at(1, day: 8), title: "翌日開始"),
        ]
        #expect(Timeline.events(events, in: day) == [
            BusyInterval(start: TestDay.at(0), end: TestDay.at(1), title: "前日から"),
            midnight, meeting,
            BusyInterval(start: TestDay.at(23), end: TestDay.at(0, day: 8), title: "翌日まで"),
        ])
    }

    @Test func zeroDurationEventsUseTheirStartDay() {
        let day = Timeline.dayRange(containing: TestDay.at(12), calendar: TestDay.tokyo)
        let midnight = BusyInterval(start: TestDay.at(0), end: TestDay.at(0), title: "当日0時")
        let morning = BusyInterval(start: TestDay.at(10), end: TestDay.at(10), title: "当日10時")
        let tomorrow = BusyInterval(start: TestDay.at(0, day: 8), end: TestDay.at(0, day: 8), title: "翌日0時")
        #expect(Timeline.events([midnight, morning, tomorrow], in: day) == [midnight, morning])
    }

    @Test func slotsShowOnlyTodaysEventsAndBlocks() {
        let events = [
            BusyInterval(start: TestDay.at(23, day: 6), end: TestDay.at(1), title: "前日から"),
            BusyInterval(start: TestDay.at(23), end: TestDay.at(1, day: 8), title: "翌日まで"),
            BusyInterval(start: TestDay.at(9, day: 8), end: TestDay.at(10, day: 8), title: "明日の予定"),
        ]
        let blocks = [
            block("focus", from: TestDay.at(10), to: TestDay.at(10, 25)),
            block("rest", from: TestDay.at(12), to: TestDay.at(12, 15)),
            block("focus", from: TestDay.at(10, day: 8), to: TestDay.at(10, 25, day: 8)),
            block("rest", from: TestDay.at(12, day: 8), to: TestDay.at(12, 15, day: 8)),
        ]
        let slots = Timeline.slots(plan: plan(events: events, blocks: blocks), tasks: [], now: TestDay.at(0, 30), calendar: TestDay.tokyo)
        #expect(slots == [
            Slot(time: "0:00", kind: .fixed, name: "前日から", span: TestDay.at(0)..<TestDay.at(1)),
            Slot(time: "10:00", kind: .task, name: "focus", span: TestDay.at(10)..<TestDay.at(10, 25)),
            Slot(time: "12:00", kind: .rest, name: "休憩", span: TestDay.at(12)..<TestDay.at(12, 15)),
            Slot(time: "23:00", kind: .fixed, name: "翌日まで", span: TestDay.at(23)..<TestDay.at(0, day: 8)),
            Slot(time: "23:30", kind: .sleep, name: "就寝", span: TestDay.at(23, 30)..<TestDay.at(23, 30)),
        ])
    }

    @Test func slotsOmitFiveMinuteRestButKeepFiveMinuteFocus() {
        let blocks = [
            block("rest", from: TestDay.at(23, 45, day: 6), to: TestDay.at(0, 5)),
            block("focus", from: TestDay.at(23, 55), to: TestDay.at(0, 20, day: 8)),
        ]
        let slots = Timeline.slots(plan: plan(blocks: blocks, bedtime: TestDay.at(0, day: 8)), tasks: [], now: TestDay.at(12), calendar: TestDay.tokyo)
        #expect(slots == [
            Slot(time: "23:55", kind: .task, name: "focus", span: TestDay.at(23, 55)..<TestDay.at(0, 20, day: 8)),
            Slot(time: "0:00", kind: .sleep, name: "就寝", span: TestDay.at(0, day: 8)..<TestDay.at(0, day: 8)),
        ])
    }

    @Test(arguments: [10, 15])
    func slotsShowOvernightRestWithAtLeastTenVisibleMinutes(_ minutes: Int) {
        let rest = block("rest", from: TestDay.at(23, 50, day: 6), to: TestDay.at(0, minutes))
        let slots = Timeline.slots(plan: plan(blocks: [rest]), tasks: [], now: TestDay.at(12), calendar: TestDay.tokyo)
        #expect(slots.first == Slot(time: "0:00", kind: .rest, name: "休憩", span: rest.startDate..<rest.endDate))
    }

    @Test(arguments: [0, 1])
    func slotsEndWithThePlansOvernightBedtime(_ hour: Int) {
        let event = BusyInterval(start: TestDay.at(23), end: TestDay.at(23, 30), title: "夜の予定")
        let night = plan(events: [event], bedtime: TestDay.at(hour, day: 8))
        let slots = Timeline.slots(plan: night, tasks: [], now: TestDay.at(22), calendar: TestDay.tokyo)
        #expect(slots == [
            Slot(time: "23:00", kind: .fixed, name: "夜の予定", span: event.start..<event.end),
            Slot(time: "\(hour):00", kind: .sleep, name: "就寝", span: night.bedtimeAt..<night.bedtimeAt),
        ])
    }

    @Test func slotsClipTheSamePlanAgainAtMidnight() {
        let afternoon = BusyInterval(start: TestDay.at(15), end: TestDay.at(16), title: "午後の予定")
        let focus = block("focus", from: TestDay.at(23, 45), to: TestDay.at(0, 15, day: 8))
        let night = plan(events: [afternoon], blocks: [focus], bedtime: TestDay.at(1, day: 8))
        let sleep = Slot(time: "1:00", kind: .sleep, name: "就寝", span: night.bedtimeAt..<night.bedtimeAt)
        let beforeMidnight = Timeline.slots(plan: night, tasks: [], now: TestDay.at(23, 59), calendar: TestDay.tokyo)
        #expect(beforeMidnight == [
            Slot(time: "15:00", kind: .fixed, name: "午後の予定", span: afternoon.start..<afternoon.end),
            Slot(time: "23:45", kind: .task, name: "focus", span: focus.startDate..<focus.endDate),
            sleep,
        ])
        let atMidnight = Timeline.slots(plan: night, tasks: [], now: TestDay.at(0, day: 8), calendar: TestDay.tokyo)
        #expect(atMidnight == [Slot(time: "0:00", kind: .task, name: "focus", span: focus.startDate..<focus.endDate), sleep])
        #expect(Timeline.highlightedIndex(in: atMidnight, for: .loading, at: TestDay.at(0, day: 8)) == 0)
    }

    @Test func timelineKeepsExistingRowsOnlyForAnEmptyPlanFromAnotherDate() {
        let now = TestDay.at(0, day: 8)
        let previousNight = plan(bedtime: TestDay.at(23, 30))
        let empty = Timeline.slots(plan: previousNight, tasks: [], now: now, calendar: TestDay.tokyo)
        #expect(empty.isEmpty)
        #expect(!Timeline.shouldReplaceTimeline(with: empty, planDate: previousNight.date, now: now, calendar: TestDay.tokyo))
        #expect(Timeline.shouldReplaceTimeline(with: empty, planDate: "2026-12-08", now: now, calendar: TestDay.tokyo))

        let midnightBedtime = plan(bedtime: now)
        let slots = Timeline.slots(plan: midnightBedtime, tasks: [], now: now, calendar: TestDay.tokyo)
        #expect(slots == [Slot(time: "0:00", kind: .sleep, name: "就寝", span: now..<now)])
        #expect(Timeline.shouldReplaceTimeline(with: slots, planDate: midnightBedtime.date, now: now, calendar: TestDay.tokyo))
    }

    @Test func cardPicksTheExactPartOfARepeatedActionBeforeTheCurrentEvent() throws {
        let now = TestDay.at(10)
        let node = TaskNode(id: UUID(), title: "下書き", isAction: true, position: 0)
        let task = TaskDTO(id: UUID(), title: "資料", goal: "", load: "normal", status: "open", source: "manual",
                           createdAt: now, fmTaskNodes: [node])
        let blocks = [9, 11].map { hour in
            var piece = block("focus", from: TestDay.at(hour), to: TestDay.at(hour, 20))
            piece.taskId = task.id
            piece.stepId = node.id
            return piece
        }
        let event = BusyInterval(start: now, end: TestDay.at(11), title: "予定")
        let day = plan(events: [event], blocks: blocks)
        let slots = Timeline.slots(plan: day, tasks: [task], now: now, calendar: TestDay.tokyo)
        let pieces = DayDecision(legacy: day).blocks
        let first = try #require(pieces.first)
        var next = try #require(pieces.last)
        #expect(Timeline.highlightedIndex(in: slots, for: .wait(next), at: now) == 2)
        #expect(Timeline.highlightedIndex(in: slots, for: .start(first), at: now) == 0)
        next.actionId = UUID()
        #expect(Timeline.highlightedIndex(in: slots, for: .start(next), at: now) == 1)
    }

    @Test func restAndWindDownChooseTheirOwnRowsEvenDuringAnEvent() {
        let now = TestDay.at(12)
        let day = plan(events: [BusyInterval(start: TestDay.at(11), end: TestDay.at(13), title: "予定")],
                       blocks: [block("rest", from: TestDay.at(9), to: TestDay.at(9, 15)),
                                block("rest", from: now, to: TestDay.at(12, 20))])
        let slots = Timeline.slots(plan: day, tasks: [], now: now, calendar: TestDay.tokyo)
        #expect(Timeline.highlightedIndex(in: slots, for: .rest(until: TestDay.at(12, 20)), at: now) == 2)
        #expect(Timeline.highlightedIndex(in: slots, for: .rest(until: TestDay.at(12, 30)), at: now) == 1)
        #expect(Timeline.highlightedIndex(in: slots, for: .windDown, at: now) == 3)
    }

    @Test func movingTheClockUsesOneOngoingRowThenTheNextEvenWithoutRebuilding() {
        let events = [
            BusyInterval(start: TestDay.at(13), end: TestDay.at(14), title: "午後"),
            BusyInterval(start: TestDay.at(9), end: TestDay.at(10), title: "午前"),
            BusyInterval(start: TestDay.at(9, 30), end: TestDay.at(11), title: "重複"),
        ]
        let day = plan(events: events, bedtime: TestDay.at(12))
        let slots = Timeline.slots(plan: day, tasks: [], now: TestDay.at(8), calendar: TestDay.tokyo)
        #expect(slots.map(\.name) == ["午前", "重複", "就寝", "午後"])
        func selected(_ now: Date) -> Int? {
            Timeline.highlightedIndex(in: slots, for: .clear(hasOpenTasks: false), at: now)
        }
        #expect(selected(TestDay.at(8)) == 0)
        #expect(selected(TestDay.at(9, 45)) == 0)
        #expect(selected(TestDay.at(10)) == 1)
        #expect(selected(TestDay.at(11)) == 2)
        #expect(selected(TestDay.at(12)) == 2)
        #expect(selected(TestDay.at(12, 1)) == 3)
        #expect(selected(TestDay.at(14)) == nil)
        #expect(Timeline.highlightedIndex(in: [], for: .failed, at: TestDay.at(9)) == nil)
    }

    @Test func nextEventReturnsTheFirstFutureStartAcrossMidnight() {
        let now = TestDay.at(23)
        let ongoing = BusyInterval(start: TestDay.at(22, 45), end: TestDay.at(23, 30), title: "進行中")
        let startingNow = BusyInterval(start: now, end: TestDay.at(23, 45), title: "今開始")
        let afterMidnight = BusyInterval(start: TestDay.at(0, 15, day: 8), end: TestDay.at(1, day: 8), title: "明日未明")
        #expect(Timeline.nextEvent(in: [ongoing, startingNow], now: now) == nil)
        #expect(Timeline.nextEvent(in: [ongoing, startingNow, afterMidnight], now: now) == afterMidnight)
    }
}
