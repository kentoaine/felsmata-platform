import Foundation
import Testing
import UserNotifications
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
                status: status, source: "call", createdAt: now, completedAt: nil)
    }

    private func plan(_ blocks: [(UUID, Double)], from anchor: Date? = nil) -> DayPlanDTO {
        let base = anchor ?? now
        let focus = blocks.map { taskID, minutes in
            let start = base.addingTimeInterval(minutes * 60)
            return PlanBlock(kind: "focus", start: start.timeIntervalSince1970 * 1000,
                             end: start.addingTimeInterval(1500).timeIntervalSince1970 * 1000,
                             taskId: taskID, stepId: nil, title: "行動")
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
        #expect(slot.name == "行動")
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
        #expect(tasks.map(\.isAgreed) == [true, false, false, false, false])
        #expect(tasks.last?.name == "行動")
        #expect(slots.first { $0.kind == .fixed }?.symbol == "calendar")
        #expect(slots.filter { $0.kind != .task }.allSatisfy { $0.agreementValue.isEmpty })

        let afterFour = start.addingTimeInterval(4 * 3600)
        let previous = Timeline.slots(plan: day, tasks: [agreed], now: afterFour, calendar: calendar)
        #expect(previous.first?.isAgreed == true)
        day.date = "2026-12-13"
        let refreshed = Timeline.slots(plan: day, tasks: [agreed], now: afterFour, calendar: calendar)
        #expect(refreshed.first?.isAgreed == false)
    }

    @Test func tonightCanIncludeAnActionAfterMidnightButBeforeThePlanChanges() throws {
        let now = try #require(Timestamp.parse("2026-12-12T23:50:00+09:00"))
        let afterMidnight = now.addingTimeInterval(30 * 60)
        var task = row("資料")
        let node = TaskNode(id: UUID(), title: "見出しを書く", isAction: true, position: 0)
        task.fmTaskNodes = [node]
        task.plannedAt = afterMidnight
        var day = plan([(task.id, 30), (task.id, 260)], from: now)
        day.blocks[0].stepId = node.id
        day.blocks[1].stepId = node.id
        let slots = Timeline.slots(plan: day, tasks: [task], now: now, calendar: calendar).filter { $0.kind == .task }
        #expect(slots.count == 1)
        #expect(slots.first?.time == "翌0:20")
        #expect(slots.first?.agreedTime == "翌0:20")
        #expect(slots.first?.target?.nodeID == node.id)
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

    @Test func focusSuspendsFutureSuggestionsAndAppointmentsUntilItEnds() {
        let other = row("整理")
        let agreed = row("発表", plannedIn: 30)
        let day = plan([(other.id, 10), (agreed.id, 30)])
        let tasks = [other, agreed]
        let before = FocusReminders.reminders(plan: day, tasks: tasks, now: now)
        let pending = before.map { FocusReminders.request(for: $0, now: now) }
        let during = FocusReminders.reminders(plan: day, tasks: tasks, now: now, focusing: true)
        #expect(during.isEmpty)
        #expect(FocusReminders.reminders(plan: nil, tasks: tasks, now: now, focusing: true).isEmpty)
        #expect(FocusReminders.obsolete(pending, replacingWith: during, retaining: [], owner: UUID()).count == 2)
        let after = FocusReminders.reminders(plan: day, tasks: tasks, now: now.addingTimeInterval(300))
        #expect(after.map(\.taskID) == [other.id, agreed.id])
    }

    @Test func agreedStartsComeFirstAndReplaceThatTasksPlanBlock() {
        let slides = row("英語のスライド", plannedIn: 3 * 24 * 60)
        let math = row("数学の課題")
        let done = row("済んだ課題", plannedIn: 30, status: "done")
        let reminders = FocusReminders.reminders(plan: plan([(slides.id, 60), (math.id, 120), (done.id, 30)]),
                                                 tasks: [slides, math, done], now: now)
        #expect(reminders.map(\.title) == ["数学の課題", "英語のスライド"])
        #expect(reminders.last?.at == slides.plannedAt)
        #expect(reminders.last?.body == "決めとった時間やね。そろそろ始めよか。")
        #expect(reminders.first?.body == "行動・25分")
        #expect(reminders.first?.start.minutes == 25)
    }

    @Test func notificationCarriesTheAgreedActionAndDoesNotReuseTodaysNodeForTomorrow() throws {
        let start = try #require(Timestamp.parse("2026-12-12T10:00:00+09:00"))
        var task = row("資料")
        task.plannedAt = start.addingTimeInterval(3_600)
        var today = plan([(task.id, 60)], from: start)
        let node = UUID()
        today.blocks[0].stepId = node
        let reminder = try #require(FocusReminders.reminders(plan: today, tasks: [task], now: start).first)
        #expect(reminder.start == FocusReminders.Start(taskID: task.id, nodeID: node, minutes: 25))
        #expect(FocusReminders.Start(userInfo: reminder.start.userInfo) == reminder.start)
        #expect(FocusReminders.Start(userInfo: ["taskId": task.id.uuidString, "nodeId": "invalid"]) == nil)
        task.plannedAt = start.addingTimeInterval(90_000)
        let future = try #require(FocusReminders.reminders(plan: today, tasks: [task], now: start).first)
        #expect(future.start.nodeID == nil)
        #expect(FocusReminders.Start(userInfo: future.start.userInfo) == FocusReminders.Start(taskID: task.id))
        task.plannedAt = nil
        let provisional = try #require(FocusReminders.reminders(plan: today, tasks: [task], now: start).first)
        #expect(provisional.start.nodeID == node)
    }

    @MainActor @Test func tappingOneNotificationNeverStartsAnotherActionInstead() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let next = try #require(store.nextAction)
        let other = try #require(next.task.actions.last)
        #expect(other.id != next.action.id)
        store.startFocus(from: .init(taskID: next.task.id, nodeID: UUID()))
        #expect(store.focus == nil)
        store.startFocus(from: .init(taskID: next.task.id, nodeID: other.id))
        #expect(store.focus?.nodeID == other.id)
        store.handleFocus(.stop)
        store.startFocus(from: .init(taskID: next.task.id))
        #expect(store.focus?.nodeID == next.action.id)
        store.handleFocus(.stop)
        await store.focusTracker.flush()?.value
    }

    @Test func futureStartsInsideAMinuteKeepTheirExactTimeAndPastAppointmentsDoNotRepeat() throws {
        let soon = row("すぐ", plannedIn: 0.5)
        let past = row("過ぎた", plannedIn: -10)
        let scheduled = FocusReminders.reminders(plan: plan([]), tasks: [soon, past], now: now)
        #expect(scheduled.map(\.taskID) == [soon.id])
        let message = try #require(scheduled.first)
        let request = FocusReminders.request(for: message, now: now.addingTimeInterval(10))
        #expect((request.trigger as? UNTimeIntervalNotificationTrigger)?.timeInterval == 20)
        #expect(FocusReminders.request(for: message, now: now.addingTimeInterval(30)).trigger == nil)
    }

    @Test func aStartMoreThanTwoMinutesLateIsDroppedButLaterActionsStayBooked() throws {
        let task = row("作業")
        let first = UUID()
        let second = UUID()
        var day = plan([(task.id, 0), (task.id, 20)])
        day.blocks[0].stepId = first
        day.blocks[1].stepId = second
        let edge = FocusReminders.reminders(plan: day, tasks: [task], now: now.addingTimeInterval(120))
        #expect(edge.map(\.start.nodeID) == [first, second])
        let late = FocusReminders.reminders(plan: day, tasks: [task], now: now.addingTimeInterval(121))
        #expect(late.map(\.start.nodeID) == [second])
        #expect(late.first?.at == now.addingTimeInterval(1200))
    }

    @Test func aSentStartDoesNotSuppressTheSameActionRescheduledForLater() throws {
        let task = row("作業")
        let action = UUID()
        var day = plan([(task.id, 0)])
        day.blocks[0].stepId = action
        let later = now.addingTimeInterval(90)
        let sent = try #require(FocusReminders.reminders(plan: day, tasks: [task], now: now).first)
        let unchanged = FocusReminders.reminders(plan: day, tasks: [task], now: later, reminded: [sent.reservationKey])
        #expect(unchanged.isEmpty)
        day.blocks[0].start += 1_800_000
        day.blocks[0].end += 1_800_000
        let moved = FocusReminders.reminders(plan: day, tasks: [task], now: later, reminded: [sent.reservationKey])
        let next = try #require(moved.first)
        #expect(next.start.nodeID == action)
        let request = FocusReminders.request(for: next, now: later)
        #expect((request.trigger as? UNTimeIntervalNotificationTrigger)?.timeInterval == 1710)
    }

    @Test func firstActionIsReadyNowEvenAfterThePlanResponseTakesTime() throws {
        let task = row("資料")
        let nodeID = UUID()
        var day = plan([(task.id, 0)])
        day.blocks[0].stepId = nodeID
        let received = now.addingTimeInterval(3)
        let pending = FocusReminders.reminders(plan: day, tasks: [task], now: received)
        let first = try #require(pending.first)
        #expect(pending.count == 1 && first.at == now)
        #expect(first.body.contains("今から始められます"))
        let request = FocusReminders.request(for: first, now: received)
        #expect(request.trigger == nil)
        #expect(request.content.categoryIdentifier == FocusReminders.category)
        #expect(FocusReminders.Start(userInfo: request.content.userInfo) == .init(taskID: task.id, nodeID: nodeID, minutes: 25))
        #expect(FocusReminders.reminders(plan: day, tasks: [task], now: received, focusing: true).isEmpty)
        day.blocks[0].stepId = nil
        let old = try #require(FocusReminders.reminders(plan: day, tasks: [task], now: received).first)
        day.blocks[0].stepId = nodeID
        #expect(FocusReminders.reminders(plan: day, tasks: [task], now: received, reminded: [old.reservationKey]).isEmpty)
        #expect(FocusReminders.reminders(plan: day, tasks: [task], now: now.addingTimeInterval(1500)).isEmpty)
    }

    @Test func recomputingThePlanKeepsOnlyTheFirstValidBlockAndPrioritizesExplicitTimes() throws {
        let first = row("一つ目")
        let other = row("二つ目")
        let booked = row("時刻指定", plannedIn: 120)
        let done = row("完了", status: "done")
        var day = plan([(first.id, 40), (first.id, -30), (first.id, 0), (other.id, 0.5), (booked.id, 0), (done.id, 0), (UUID(), 0)])
        let tasks = [first, other, booked, done]
        let all = FocusReminders.reminders(plan: day, tasks: tasks, now: now)
        #expect(all.map(\.taskID) == [first.id, other.id, booked.id])
        #expect(all.map(\.at) == [now, now.addingTimeInterval(30), now.addingTimeInterval(7200)])
        let one = FocusReminders.reminders(plan: day, tasks: tasks, now: now, limit: 1, reminded: [all[2].reservationKey])
        #expect(one.map(\.taskID) == [booked.id])
        day.blocks[2].kind = "break"
        #expect(FocusReminders.reminders(plan: day, tasks: tasks, now: now).first?.taskID == other.id)
    }

    @MainActor @Test func replacingReservationsHandlesFocusAndLateReplansWithoutDuplicates() async throws {
        let owner = UUID()
        let task = row("作業")
        var day = plan([(task.id, 10)])
        day.blocks[0].stepId = UUID()
        var pending: [UNNotificationRequest] = []
        func update(_ plan: DayPlanDTO?, seconds: Double, focusing: Bool = false) async {
            await FocusReminders.replace(plan: plan, tasks: [task], owner: owner, focusing: focusing,
                                         now: now.addingTimeInterval(seconds), allowed: true, pending: pending,
                                         remove: { ids in pending.removeAll { ids.contains($0.identifier) } },
                                         add: { request in
                                             pending.removeAll { $0.identifier == request.identifier }
                                             pending.append(request)
                                         })
        }
        await update(day, seconds: 0)
        #expect(pending.count == 1)
        await update(nil, seconds: 10)
        #expect(pending.count == 1)
        await update(nil, seconds: 20, focusing: true)
        #expect(pending.isEmpty)
        await update(day, seconds: 30)
        #expect(pending.count == 1)
        pending.removeAll()
        await update(day, seconds: 601)
        #expect(pending.isEmpty)
        day.blocks[0].start += 1_800_000
        day.blocks[0].end += 1_800_000
        await update(day, seconds: 602)
        let later = try #require(pending.first)
        #expect((later.trigger as? UNTimeIntervalNotificationTrigger)?.timeInterval == 1798)
        await update(nil, seconds: 610)
        pending.removeAll()
        await update(day, seconds: 2401)
        #expect(pending.isEmpty)
        await update(nil, seconds: 86_400)
    }

    @Test func theReminderHistoryUsesThePlanningDayAndDoesNotCountUnsentReservations() throws {
        let morning = try #require(Timestamp.parse("2026-12-14T03:59:30+09:00"))
        let past = morning.addingTimeInterval(-60)
        let reservations = ["sent": past, "pending": morning.addingTimeInterval(15), "old": morning.addingTimeInterval(-86400)]
        #expect(FocusReminders.elapsed(reservations, now: morning) == ["sent": past])
        #expect(FocusReminders.elapsed(reservations, now: morning.addingTimeInterval(30)).isEmpty)
    }

    @Test func missingPlanRetainsOtherSuggestionsButReplacesOrCancelsExplicitStarts() throws {
        let untouched = row("整理")
        var cleared = row("図", plannedIn: 30)
        var changed = row("資料", plannedIn: 90)
        var finished = row("確認")
        var tasks = [untouched, cleared, changed, finished]
        let previous = plan([(untouched.id, 20), (finished.id, 60)])
        let pending = FocusReminders.reminders(plan: previous, tasks: tasks, now: now).map {
            FocusReminders.request(for: $0, now: now)
        }
        cleared.plannedAt = nil
        changed.plannedAt = now.addingTimeInterval(3600)
        finished.status = "done"
        tasks = [untouched, cleared, changed, finished]
        #expect(FocusReminders.retainedSuggestions(pending, tasks: tasks) == [untouched.id])
        let fresh = FocusReminders.reminders(plan: nil, tasks: tasks, now: now)
        #expect(fresh.map(\.taskID) == [changed.id])
        let item = try #require(fresh.first)
        #expect(item.at == changed.plannedAt && item.start.nodeID == nil)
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
