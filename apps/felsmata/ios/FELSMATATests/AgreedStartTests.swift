import Foundation
import Testing
@testable import FELSMATA

struct AgreedStartTests {
    private let now = Date(timeIntervalSince1970: 1_797_000_000)
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
        return calendar
    }()

    private func row(_ title: String, plannedIn minutes: Double? = nil, status: String = "open") -> TaskDTO {
        TaskDTO(id: UUID(), categoryId: nil, title: title, goal: "", dueAt: nil,
                plannedAt: minutes.map { now.addingTimeInterval($0 * 60) }, load: "normal",
                status: status, source: "call", createdAt: now, completedAt: nil, fmTaskSteps: [])
    }

    private func plan(_ blocks: [(UUID, Double)], from anchor: Date? = nil) -> DayPlanDTO {
        let base = anchor ?? now
        let focus = blocks.map { taskID, minutes in
            let start = base.addingTimeInterval(minutes * 60)
            return PlanBlock(kind: "focus", start: start.timeIntervalSince1970 * 1000,
                             end: start.addingTimeInterval(1500).timeIntervalSince1970 * 1000,
                             taskId: taskID, stepId: nil, title: "一歩")
        }
        return DayPlanDTO(date: "2026-12-12", level: "steady", blocks: focus, events: [],
                          windDownAt: base.addingTimeInterval(36_000), bedtimeAt: base.addingTimeInterval(40_000),
                          sleepDebtMinutes: 0)
    }

    @Test(arguments: [
        ("2026-12-12T03:59:59+09:00", false),
        ("2026-12-11T19:00:00Z", true),
        ("2026-12-12T23:59:59+09:00", true),
        ("2026-12-13T00:00:00+09:00", true),
        ("2026-12-13T03:59:59+09:00", true),
        ("2026-12-13T04:00:00+09:00", false),
    ])
    func timelineUsesThePlansTokyoDayEvenWhenDisplayedInUTC(timestamp: String, expected: Bool) throws {
        let start = try #require(Timestamp.parse("2026-12-12T10:00:00+09:00"))
        let plannedAt = try #require(Timestamp.parse(timestamp))
        var task = row("整理")
        task.plannedAt = plannedAt
        let day = plan([(task.id, 0)], from: start)
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt
        let slots = Timeline.slots(plan: day, tasks: [task], now: start, calendar: utc)
        let slot = try #require(slots.first { $0.kind == .task })
        #expect(slot.name == task.title)
        #expect(slot.time == "1:00")
        #expect(slot.isAgreed == expected)
        #expect(slot.agreementValue == (expected ? "決まり" : "案"))
        #expect(slot.symbol == (expected ? "square.fill" : "square.dashed"))
    }

    @Test func afterMidnightUsesThePlanDateAndMatchesTasksByID() throws {
        let start = try #require(Timestamp.parse("2026-12-13T00:10:00+09:00"))
        var agreed = row("整理")
        agreed.plannedAt = start.addingTimeInterval(-40 * 60)
        let draft = row(agreed.title)
        var day = plan([(agreed.id, 0), (agreed.id, 30), (draft.id, 60), (agreed.id, 90), (UUID(), 120)], from: start)
        day.events = [BusyInterval(start: start.addingTimeInterval(3 * 3600), end: start.addingTimeInterval(3 * 3600 + 600), title: "休息")]
        let slots = Timeline.slots(plan: day, tasks: [draft, agreed], now: start, calendar: calendar)
        let tasks = slots.filter { $0.kind == .task }
        #expect(tasks.map(\.isAgreed) == [true, false, true, false])
        #expect(tasks.last?.name == "一歩")
        #expect(slots.first { $0.kind == .fixed }?.symbol == "calendar")
        #expect(slots.filter { $0.kind != .task }.allSatisfy { $0.agreementValue.isEmpty })

        let afterFour = start.addingTimeInterval(4 * 3600)
        let previous = Timeline.slots(plan: day, tasks: [agreed], now: afterFour, calendar: calendar)
        #expect(previous.first?.isAgreed == true)
        day.date = "2026-12-13"
        let refreshed = Timeline.slots(plan: day, tasks: [agreed], now: afterFour, calendar: calendar)
        #expect(refreshed.first?.isAgreed == false)
    }

    @MainActor @Test func changingOnlyPlannedAtUpdatesTheStoredTimeline() throws {
        let store = try #require(SampleData.store())
        let start = try #require(Timestamp.parse("2026-12-12T12:00:00+09:00"))
        var task = row("整理")
        store.plan = plan([(task.id, 0)], from: start)
        func refreshedSlot() throws -> Slot {
            store.mergeTasks([task])
            store.rebuild(now: start)
            return try #require(store.timeline.first { $0.kind == .task })
        }
        let draft = try refreshedSlot()
        #expect(!draft.isAgreed)
        task.plannedAt = start.addingTimeInterval(-3600)
        let agreed = try refreshedSlot()
        #expect(agreed != draft && agreed.isAgreed)
        task.plannedAt = nil
        #expect(try refreshedSlot() == draft)
    }

    @Test func agreedStartsComeFirstAndReplaceThatTasksPlanBlock() {
        let slides = row("英語のスライド", plannedIn: 3 * 24 * 60)
        let math = row("数学の課題")
        let done = row("済んだ課題", plannedIn: 30, status: "done")
        let reminders = FocusReminders.reminders(plan: plan([(slides.id, 60), (math.id, 120), (done.id, 30)]),
                                                 tasks: [slides, math, done], now: now)
        #expect(reminders.map(\.title) == ["数学の課題", "英語のスライド"])
        #expect(reminders.last?.at == slides.plannedAt)
        #expect(reminders.last?.body == "決めた時間やで。そろそろ始めよか。")
        #expect(reminders.first?.body == "一歩")
    }

    @Test func passedOrImminentStartsAreSkipped() {
        let soon = row("すぐ", plannedIn: 0.5)
        let past = row("過ぎた", plannedIn: -10)
        #expect(FocusReminders.reminders(plan: plan([]), tasks: [soon, past], now: now).isEmpty)
    }

    @Test func startLabelShowsTimeTodayAndDateLater() {
        let today = calendar.date(bySettingHour: 23, minute: 55, second: 0, of: now) ?? now
        #expect(TaskMapping.startText(today, now: now, calendar: calendar) == "23:55")
        let tomorrow = today.addingTimeInterval(24 * 3600)
        #expect(TaskMapping.startText(tomorrow, now: now, calendar: calendar) == "明日 23:55")
        #expect(TaskMapping.startText(now.addingTimeInterval(-60), now: now, calendar: calendar) == nil)
        #expect(TaskMapping.startText(nil, now: now, calendar: calendar) == nil)
    }
}
