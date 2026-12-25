import Foundation
import Testing
@testable import FELSMATA

struct TaskHorizonTests {
    let now: Date
    let due: Date

    init() throws {
        now = try #require(Timestamp.parse("2026-12-13T13:00:00+09:00"))
        due = try #require(Timestamp.parse("2026-12-28T15:00:00+09:00"))
    }

    private func goal(_ name: String, dueAt: Date?) -> TaskItem {
        var task = TaskItem(id: UUID(), title: name, dueAt: dueAt, isPlannedToday: true, category: "", statusIsDone: false)
        task.nodes = ["見出しを選ぶ", "結論を書く"].enumerated().map { offset, title in
            TaskNode(id: UUID(), title: title, isAction: true, position: offset)
        }
        return task
    }

    private func plan(for task: TaskItem, days: [SpreadDayDTO], count: Int = 2) -> DayPlanDTO {
        let spread = SpreadDTO(taskId: task.id, dueAt: task.dueAt, remainingActions: count,
                               days: days, unplacedActions: 0, horizonComplete: true)
        return DayPlanDTO(date: Timestamp.planDay(now), level: "steady", blocks: [], events: [], windDownAt: now,
                          bedtimeAt: now, sleepDebtMinutes: 0, spread: [spread], decision: DayDecision())
    }

    @Test func weeksUseCalendarMondaysAndKeepSplitActionContinuations() {
        let weeks = TaskHorizon.weeks([
            .init(date: "2026-12-14", actionCount: 0, minutes: 15),
            .init(date: "2026-12-13", actionCount: 1),
            .init(date: "2026-12-12", actionCount: 3),
            .init(date: "2026-12-15", actionCount: 0),
            .init(date: "2027-01-01", actionCount: 1),
            .init(date: "2027-02-31", actionCount: 1)
        ], today: Timestamp.planDay(now))
        #expect(weeks.map(\.label) == ["今週", "来週", "12/28の週"])
        #expect(weeks.map(\.starts) == [1, 0, 1])
        #expect(weeks.map(\.summary) == ["今週 1つ", "来週に続き", "12/28の週 1つ"])
    }

    @Test func previewKeepsSundayAndMondaysContinuationOnOneScale() throws {
        let task = goal("発表", dueAt: due)
        let plan = plan(for: task, days: [
            .init(date: "2026-12-14", actionCount: 0, minutes: 15),
            .init(date: "2026-12-13", actionCount: 1, minutes: 30),
            .init(date: "2026-12-16", actionCount: 1, minutes: 10)
        ])
        let featured = try #require(TaskHorizon(tasks: [task], plan: plan, now: now).featured)
        let weeks = featured.previewWeeks
        #expect(weeks.map(\.summary) == ["今週 1つ", "来週 1つ"])
        #expect(weeks.map { $0.marks(relativeTo: featured.peakMinutes) } == [
            [.empty, .empty, .empty, .empty, .empty, .empty, .load(1)],
            [.load(0.5), .empty, .load(1.0 / 3), .empty, .empty, .empty, .empty]
        ])
        #expect(weeks.last?.spokenDetail == "12/14 に続き、12/16 に1つ。12/14に多めに配分")
    }

    @Test func previewLabelsSeparatedWeeksAcrossNewYearAndLeavesLaterWeeksInDetails() throws {
        let nextYear: Date = try #require(Timestamp.parse("2027-01-12T15:00:00+09:00"))
        let task = goal("原稿", dueAt: nextYear)
        let plan = plan(for: task, days: [
            .init(date: "2026-12-13", actionCount: 1, minutes: 25),
            .init(date: "2027-01-01", actionCount: 0, minutes: 25),
            .init(date: "2027-01-04", actionCount: 1, minutes: 25)
        ])
        let featured = try #require(TaskHorizon(tasks: [task], plan: plan, now: now).featured)
        #expect(featured.previewWeeks.map(\.summary) == ["今週 1つ", "12/28の週に続き"])
        #expect(featured.summary == "今週 1つ　12/28の週に続き　…")
        #expect(featured.previewWeeks.last?.marks(relativeTo: featured.peakMinutes) ==
                [.empty, .empty, .empty, .empty, .load(1), .empty, .empty])
        #expect(featured.weeks.last?.days.first?.label == "1/4")
    }

    @Test func missingAmountsShowPresenceOnlyAndEmptyDaysDoNotCreateAPreview() throws {
        let task = goal("発表", dueAt: due)
        var plan = plan(for: task, days: [
            .init(date: "2026-12-14", actionCount: 2),
            .init(date: "2026-12-15"),
            .init(date: "2026-12-16", actionCount: 0, minutes: 0)
        ])
        let single = try #require(TaskHorizon(tasks: [task], plan: plan, now: now).featured)
        #expect(single.previewWeeks.isEmpty)
        #expect(single.summary == "来週 2つ")
        plan.spread?[0].days.append(.init(date: "2026-12-17", minutes: 20))
        plan.spread?[0].horizonComplete = false
        let partial = try #require(TaskHorizon(tasks: [task], plan: plan, now: now).featured)
        #expect(partial.previewWeeks.first?.marks(relativeTo: partial.peakMinutes) ==
                [.work, .empty, .empty, .load(1), .empty, .empty, .empty])
        #expect(partial.previewWeeks.first?.spokenDetail == "12/14 に2つ、12/17 に作業あり")
        #expect(partial.summary == "仮案　来週 2つ")
    }

    @Test func previewsKeepUnplacedWorkTentativeAndPreserveDeadlineWarnings() throws {
        let task = goal("原稿", dueAt: due)
        var plan = plan(for: task, days: [
            .init(date: "2026-12-13", actionCount: 1, minutes: 20),
            .init(date: "2026-12-14", actionCount: 0, minutes: 5)
        ])
        plan.spread?[0].unplacedActions = 1
        let pending = try #require(TaskHorizon(tasks: [task], plan: plan, now: now).featured)
        #expect(pending.state == .pending)
        #expect(pending.summary == "仮案　今週 1つ　来週に続き")
        plan.decision?.outlooks = [.init(taskId: task.id, dueAt: due.timeIntervalSince1970 * 1000, outlook: .tight)]
        let tight = try #require(TaskHorizon(tasks: [task], plan: plan, now: now).featured)
        #expect(tight.summary == "締切までの余白が少なめです")
        #expect(tight.previewWeeks.map(\.summary) == ["今週 1つ", "来週に続き"])
    }

    @Test func pausedWorkFollowsTheNewAllocationWithoutLeavingAMarkToday() throws {
        let task = goal("原稿", dueAt: due)
        let before = plan(for: task, days: [
            .init(date: "2026-12-13", actionCount: 1),
            .init(date: "2026-12-14", actionCount: 1)
        ])
        let after = plan(for: task, days: [
            .init(date: "2026-12-14", actionCount: 1),
            .init(date: "2026-12-16", actionCount: 1)
        ])
        let original = TaskHorizon(tasks: [task], plan: before, now: now)
        #expect(original.featured?.previewWeeks.map(\.label) == ["今週", "来週"])
        let paused = TaskHorizon(tasks: [task], plan: after, now: now, declined: Set(task.actions.map(\.id)))
        let featured = try #require(paused.featured)
        #expect(featured.previewWeeks.map(\.label) == ["来週"])
        #expect(featured.peakMinutes == nil)
        #expect(featured.previewWeeks.first?.marks(relativeTo: featured.peakMinutes) ==
                [.work, .empty, .work, .empty, .empty, .empty, .empty])
        #expect(featured.next == nil)
    }

    @Test func staleDatesAndFailedRefreshNeverShowAnOldAllocation() {
        let task = goal("発表", dueAt: due)
        let plan = plan(for: task, days: [.init(date: "2026-12-13", actionCount: 2)])
        let valid = TaskHorizon(tasks: [task], plan: plan, now: now)
        #expect(valid.featured?.summary == "今週 2つ")
        var changed = task
        changed.dueAt = due.addingTimeInterval(86_400)
        let changedGoal = TaskHorizon(tasks: [changed], plan: plan, now: now).featured
        #expect(changedGoal?.state == .refreshing && changedGoal?.weeks == [])
        let failed = TaskHorizon(tasks: [task], plan: plan, now: now, failed: true)
        #expect(failed.featured?.state == .refreshing)
        let later = TaskHorizon(tasks: [task], plan: plan, now: now.addingTimeInterval(86_400))
        #expect(later.featured?.weeks == [])
    }

    @Test func progressMovesTheNextStepOnlyAfterTheUserCompletesAnAction() throws {
        var task = goal("発表", dueAt: due)
        let original = plan(for: task, days: [.init(date: "2026-12-13", actionCount: 2)])
        let first = try #require(task.actions.first)
        task.setAction(first.id, done: true, now: now)
        let pending = TaskHorizon(tasks: [task], plan: original, now: now).featured
        #expect(pending?.state == .refreshing && pending?.remaining == 1)
        let updated = plan(for: task, days: [.init(date: "2026-12-14", actionCount: 1)], count: 1)
        let after = TaskHorizon(tasks: [task], plan: updated, now: now).featured
        #expect(after?.summary == "来週 1つ" && after?.next == "結論を書く")
        let last = try #require(task.actions.last)
        task.setAction(last.id, done: true, now: now)
        #expect(TaskHorizon(tasks: [task], plan: updated, now: now).goals.isEmpty)
    }

    @Test func homeKeepsTomorrowVisibleAlongsideOverdueAndTodayWork() {
        let overdue = goal("昨日の精算", dueAt: now.addingTimeInterval(-86_400))
        let today = goal("今日の提出", dueAt: now.addingTimeInterval(3_600))
        let next = goal("発表", dueAt: due)
        let tasks = [overdue, today, next]
        var plan = plan(for: next, days: [.init(date: "2026-12-15", actionCount: 2)])
        let ordinary = TaskHorizon(tasks: tasks, plan: plan, now: now)
        #expect(ordinary.featured?.id == next.id)
        #expect(ordinary.featured?.summary == "来週 2つ")
        #expect(ordinary.goals.contains { $0.id == overdue.id && $0.state == .overdue })
        plan.decision?.outlooks = [.init(taskId: today.id, dueAt: now.addingTimeInterval(3_600).timeIntervalSince1970 * 1000, outlook: .short)]
        #expect(TaskHorizon(tasks: tasks, plan: plan, now: now).featured?.id == today.id)
        #expect(TaskHorizon(tasks: [today, overdue], plan: plan, now: now).featured?.id == today.id)
    }

    @Test func timeShortageAndAnIncompleteHorizonAreDifferent() {
        let other = goal("先に締切", dueAt: due.addingTimeInterval(-86_400))
        let task = goal("発表", dueAt: due)
        let open = goal("メモ", dueAt: nil)
        var plan = plan(for: task, days: [.init(date: "2026-12-15", actionCount: 2)])
        plan.spread?[0].unplacedMinutes = 10
        let outlook = DayDecision.Outlook(taskId: task.id, dueAt: due.timeIntervalSince1970 * 1000, outlook: .ok)
        plan.decision?.outlooks = [outlook]
        let unconfirmed = TaskHorizon(tasks: [task], plan: plan, now: now)
        #expect(unconfirmed.featured?.state == .pending)
        #expect(unconfirmed.featured?.state.needsAttention == false)
        plan.decision?.outlooks[0].outlook = .short
        plan.decision?.outlooks[0].shortageMinutes = 10
        let horizon = TaskHorizon(tasks: [other, open, task], plan: plan, now: now)
        #expect(horizon.featured?.id == task.id && horizon.featured?.state == .short)
        #expect(horizon.goals.last?.state == .unscheduled)
        plan.decision?.outlooks = []
        plan.spread?[0].horizonComplete = false
        let partial = TaskHorizon(tasks: [task], plan: plan, now: now)
        #expect(partial.featured?.state == .partial)
        #expect(partial.featured?.summary == "仮案　来週 2つ")
        let overdue = goal("過ぎた締切", dueAt: now.addingTimeInterval(-1))
        #expect(TaskHorizon(tasks: [overdue], plan: nil, now: now).featured?.state == .overdue)
    }

    @Test func detailsAndHorizonUseTheSameDecisionAndExcludePausedSteps() throws {
        var task = goal("発表", dueAt: due)
        var plan = plan(for: task, days: [.init(date: "2026-12-13", actionCount: 2)])
        let first = try #require(task.actions.first)
        let last = try #require(task.actions.last)
        let pieces = [last, first].enumerated().map { index, node in
            DayDecision.Piece(actionId: node.id, taskId: task.id, title: node.title,
                              start: Double(index) * 600_000, end: Double(index + 1) * 600_000)
        }
        plan.decision?.blocks = Array(pieces.reversed())
        #expect(TaskHorizon(tasks: [task], plan: plan, now: now).featured?.next == last.title)
        #expect(task.nextStep(in: plan.decision, excluding: [])?.id == last.id)
        plan.decision?.next = .start(pieces[1])
        #expect(TaskHorizon(tasks: [task], plan: plan, now: now).featured?.next == first.title)
        #expect(TaskHorizon(tasks: [task], plan: plan, now: now, declined: [first.id]).featured?.next == last.title)
        #expect(task.nextStep(in: plan.decision, excluding: [last.id, first.id]) == nil)
        task.setAction(first.id, done: true, now: now)
        #expect(TaskHorizon(tasks: [task], plan: plan, now: now).featured?.next == last.title)
    }

    @Test func replanningTellsWhereTheRemovedWorkGoesWithoutInventingANewTime() throws {
        let task = goal("発表", dueAt: due)
        var before = plan(for: task, days: [.init(date: "2026-12-13", actionCount: 2)])
        let node = try #require(task.actions.first)
        before.decision?.blocks = [.init(actionId: node.id, taskId: task.id, title: node.title, start: 0, end: 600_000)]
        var after = plan(for: task, days: [.init(date: "2026-12-14", actionCount: 2)])
        #expect(PlanChange.line(from: before, to: after, now: now).contains("明日"))
        #expect(PlanChange.line(from: after, to: before, now: now, taskID: task.id).contains("今日の計画に追加"))
        #expect(PlanChange.line(from: before, to: after, now: now, taskID: UUID()) == "計画はそのまま")
        after.spread = nil
        #expect(!PlanChange.line(from: before, to: after, now: now).contains("明日"))
    }

    @MainActor @Test func pausingOneTaskPreservesOtherChoicesAndResetsAtFour() throws {
        let task = goal("原稿", dueAt: due)
        let other = goal("確認", dueAt: nil)
        let replies = DayReplies(owner: nil)
        let first = try #require(task.actions.first)
        let end = try #require(LifeBlockSchedule.planWindow(now: now)?.upperBound)
        replies.decline(first.id, now: now)
        replies.setPaused(true, taskID: task.id, at: now)
        let excluded = replies.exclusions(for: [task, other], at: now)
        #expect(excluded.map(\.actionId) == task.actions.map(\.id))
        #expect(excluded.allSatisfy { $0.until == end })
        #expect(replies.exclusions(for: [task], at: end).isEmpty)
        replies.setPaused(false, taskID: task.id, at: now)
        #expect(replies.exclusions(for: [task], at: now).map(\.actionId) == [first.id])
        var fixed = task
        fixed.plannedAt = now.addingTimeInterval(900)
        #expect(!fixed.canPauseForToday(at: now))
        #expect(!goal("今日が締切", dueAt: end.addingTimeInterval(-1)).canPauseForToday(at: now))
    }
}
