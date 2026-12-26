import Foundation
import Testing
@testable import FELSMATA

struct LifeBlockPresentationTests {
    private func at(_ hour: Int, _ minute: Int = 0, day: Int = 7) -> Date {
        Timestamp.planCalendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)) ?? .distantPast
    }

    @Test func newDraftAppliesDefaultsWhenSwitchingKinds() {
        var draft = LifeBlockDraft(block: nil)
        #expect(draft.kind == .coreTime)
        #expect(!draft.blocksTasks)
        #expect(draft.blocksCalls)

        draft.kind = .experiment
        #expect(draft.blocksTasks)
        draft.blocksCalls = false
        #expect(!draft.blocksCalls)

        draft.kind = .coreTime
        #expect(!draft.blocksTasks)
        #expect(draft.blocksCalls)
    }

    @Test func editingCoreTimeKeepsTasksAvailableAndAllowsChangingTheCallPreference() {
        let block = LifeBlock(kind: .experiment, blocksTasks: true, blocksCalls: false,
                              schedule: .once(start: at(10), end: at(11)))
        var draft = LifeBlockDraft(block: block)
        draft.kind = .coreTime
        #expect(!draft.blocksTasks)
        #expect(!draft.blocksCalls)

        draft.blocksTasks = true
        draft.blocksCalls = true
        #expect(draft.block.blocksCalls)
        draft.blocksCalls = false
        #expect(!draft.block.blocksTasks)
        #expect(!draft.block.blocksCalls)
        #expect(!LifeBlockDraft(block: draft.block).blocksCalls)
    }

    private func dayBody(_ routine: LifeRoutine) throws -> [String: Any] {
        let input = DayInput(now: at(9), events: [], routine: routine)
        let data = try APIClient.encoder.encode(input)
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func dayInputOmitsUnsetMealsAndPrep() throws {
        let body = try dayBody(LifeRoutine())
        #expect(Set(body.keys) == ["now", "events"])
    }

    @Test func dayInputSendsMidnightMealAndZeroPrepIndependently() throws {
        let mealOnly = try dayBody(LifeRoutine(breakfast: 0))
        #expect(mealOnly["meals"] as? [String: Int] == ["breakfast": 0])
        #expect(mealOnly["prepMinutes"] == nil)

        let prepOnly = try dayBody(LifeRoutine(prepMinutes: 0))
        #expect(prepOnly["meals"] == nil)
        #expect(prepOnly["prepMinutes"] as? Int == 0)
    }

    @Test func dayInputSendsAllMealTimesAndMaximumPrep() throws {
        let body = try dayBody(LifeRoutine(breakfast: 480, lunch: 720, dinner: 1439, prepMinutes: 180))
        #expect(Set(body.keys) == ["now", "events", "meals", "prepMinutes"])
        #expect(body["meals"] as? [String: Int] == ["breakfast": 480, "lunch": 720, "dinner": 1439])
        #expect(body["prepMinutes"] as? Int == 180)
    }

    private func fixedSlots(_ sent: LifeBlockSchedule.Plan, current: [LifeBlock], now: Date,
                            echoed: [BusyInterval]? = nil) -> [Slot] {
        let plan = DayPlanDTO(date: Timestamp.planDay(now), level: "steady", blocks: [], events: echoed ?? sent.events,
                              windDownAt: at(22), bedtimeAt: at(23), sleepDebtMinutes: 0)
        return Timeline.slots(plan: plan, tasks: [], now: now, calendar: Timestamp.planCalendar,
                              sentSchedule: sent, lifeBlocks: current).filter { $0.kind == .fixed }
    }

    @Test func timelineDistinguishesCalendarAndLocalBlocksWithIdenticalTimes() {
        let start = at(10), end = at(11), now = at(9)
        let calendar = ["会議", ""].map { BusyInterval(start: start, end: end, title: $0) }
        let blocks = ["作業室", ""].map { LifeBlock(kind: .other, name: $0, schedule: .once(start: start, end: end)) }
        let sent = LifeBlockSchedule.plan(calendarEvents: calendar, blocks: blocks, now: now)
        let slots = fixedSlots(sent, current: blocks, now: now)
        #expect(slots.map(\.name) == ["会議", "予定", "作業室", "置かない時間"])
    }

    @Test func timelineKeepsTheCalendarTimeAndDoesNotShowEventWindowsAsMeetings() {
        let now = at(8)
        let calendar = BusyInterval(start: at(9), end: at(10), title: "予定表の項目")
        let rules = [LifeBlock.EventWindow.Direction.before, .after].map {
            LifeBlock(kind: .other, blocksCalls: false, schedule: .event(.init(direction: $0, minutes: 30)))
        }
        let sent = LifeBlockSchedule.plan(calendarEvents: [calendar], blocks: rules, now: now)
        #expect(sent.events.count == 3)
        let fixed = fixedSlots(sent, current: rules, now: now)
        #expect(fixed.map(\.time) == ["9:00"])
        #expect(fixed.map(\.name) == ["予定表の項目"])
        #expect(fixedSlots(sent, current: [], now: now) == fixed)
    }

    @Test func timelineMatchesBothEndpointsBeforeClippingAtMidnight() {
        let start = at(23), end = at(2, day: 8), now = at(1, day: 8)
        let block = LifeBlock(kind: .leisure, name: "夜の予定", schedule: .once(start: start, end: end))
        let sent = LifeBlockSchedule.plan(calendarEvents: [], blocks: [block], now: now)
        let exact = fixedSlots(sent, current: [block], now: now)
        #expect(exact.map(\.time) == ["0:00"])
        #expect(exact.map(\.name) == ["夜の予定"])

        for mismatch in [BusyInterval(start: at(22), end: end, title: ""),
                         BusyInterval(start: start, end: at(3, day: 8), title: "")] {
            let different = fixedSlots(sent, current: [block], now: now, echoed: [mismatch])
            #expect(different.map(\.time) == ["0:00"])
            #expect(different.map(\.name) == ["予定"])
        }
    }

    @Test func timelineUsesEditedNameAndOmitsRemovedMovedAndDisabledBlocks() {
        let now = at(8)
        let blocks = (9...12).map { LifeBlock(kind: .other, name: "時間帯\($0)", schedule: .once(start: at($0), end: at($0 + 1))) }
        let calendar = BusyInterval(start: at(12), end: at(13), title: "予定表の項目")
        let sent = LifeBlockSchedule.plan(calendarEvents: [calendar], blocks: blocks, now: now)
        var renamed = blocks[0], moved = blocks[1]
        renamed.name = "編集後の名前"
        moved.schedule = .once(start: at(16), end: at(17))
        let disabled = LifeBlock(id: blocks[2].id, kind: .other, name: blocks[2].name,
                                 blocksTasks: false, schedule: blocks[2].schedule)
        let slots = fixedSlots(sent, current: [renamed, moved, disabled], now: now)
        #expect(slots.map(\.name) == ["編集後の名前", "予定表の項目"])
    }
}
