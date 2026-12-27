import Foundation
import Testing
@testable import FELSMATA

struct UpcomingDayTests {
    @MainActor @Test func theFirstPlanSampleHasMoreUpcomingWorkToExpand() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan))
        await store.load()
        #expect(UpcomingDay.preview(store.upcomingDays) != store.upcomingDays)
    }

    @Test func groupsActionsAndDeadlinesAcrossTasksWithoutRepeatingToday() throws {
        let (now, task, plan) = try TaskDayPlanTests.sample()
        let due = try #require(Timestamp.parse("2026-12-31T17:00:00+09:00"))
        let other = TaskItem(id: UUID(), title: "連絡", dueAt: due, isPlannedToday: false, category: "", statusIsDone: false)
        let days = UpcomingDay.schedule(tasks: [other, task], plan: plan, now: now)
        #expect(days.map(\.id) == ["2026-12-31", "2027-01-02", "2027-01-04"])
        #expect(days.map(\.label) == ["明日", "1/2", "1/4"])
        #expect(days[0].entries.map(\.kind) == [.action("下書きをする（続き）", tentative: false), .deadline(due)])
        #expect(days[0].entries.map(\.taskID) == [task.id, other.id])
        #expect(days[1].entries.map(\.kind) == [.action("図を直す", tentative: false)])
        #expect(days[2].entries.map(\.title) == ["資料を作る"])
    }

    @Test func intermediateDeadlineUsesLatestDayAndTheCurrentUnfinishedGoal() throws {
        var (now, task, plan) = try TaskDayPlanTests.sample()
        let goal = TaskNode(id: UUID(), title: "構成", isAction: false, position: 0)
        task.nodes[0].parentId = goal.id
        task.nodes.append(goal)
        plan.decision = DayDecision(milestones: [
            .init(taskId: task.id, goalId: goal.id, plannedDay: "2026-12-31", latestDay: "2027-01-01", slackDays: 1),
            .init(taskId: task.id, goalId: UUID(), plannedDay: nil, latestDay: "2027-01-01", slackDays: 0),
            .init(taskId: task.id, goalId: goal.id, plannedDay: nil, latestDay: "2026-12-32", slackDays: 0),
            .init(taskId: task.id, goalId: goal.id, plannedDay: nil, latestDay: "2027-01-06", slackDays: 0)
        ])
        let days = UpcomingDay.schedule(tasks: [task], plan: plan, now: now)
        #expect(days.map(\.id) == ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-04"])
        #expect(days[1].entries.map(\.kind) == [.milestone("構成")])
        task.nodes[0].doneAt = now
        plan.spread = nil
        #expect(UpcomingDay.schedule(tasks: [task], plan: plan, now: now).map(\.id) == ["2027-01-04"])
    }

    @Test func stalePlansNeverSuppressARealDeadlineOrInventAnAction() throws {
        let (now, task, plan) = try TaskDayPlanTests.sample()
        var changed = task
        changed.dueAt = now.addingTimeInterval(86_400)
        let days = UpcomingDay.schedule(tasks: [changed], plan: plan, now: now)
        #expect(days.map(\.label) == ["明日"])
        #expect(days == UpcomingDay.schedule(tasks: [changed], plan: nil, now: now))
        #expect(UpcomingDay.schedule(tasks: [task], plan: plan, now: now, paused: [task.id]).map(\.id) == ["2027-01-04"])
        changed.statusIsDone = true
        #expect(UpcomingDay.schedule(tasks: [changed], plan: plan, now: now).isEmpty)
        #expect(UpcomingDay.schedule(tasks: [task], plan: plan, now: try #require(task.dueAt)).isEmpty)
    }

    @Test func keepsCountsFromOlderPlansAndMarksIncompleteDays() throws {
        let (now, task, original) = try TaskDayPlanTests.sample()
        var plan = original
        plan.spread?[0].horizonComplete = false
        plan.spread?[0].days = [.init(date: "2026-12-31", actionCount: 2), .init(date: "2027-01-01", actionCount: 0)]
        let days = UpcomingDay.schedule(tasks: [task], plan: plan, now: now)
        #expect(days.map(\.label) == ["明日", "1/4"])
        #expect(days[0].entries.map(\.kind) == [.action("行動 2個", tentative: true)])
        let detail = try #require(TaskDayPlan(task: task, plan: plan, now: now))
        #expect(detail.rows.map(\.text) == ["行動 2個"])
        #expect(detail.isPartial)
        plan.spread?[0].days[1].minutes = 20
        #expect(TaskDayPlan(task: task, plan: plan, now: now)?.rows.last?.text == "続き")
        plan.spread?[0].days[0].actionCount = 40
        #expect(UpcomingDay.schedule(tasks: [task], plan: plan, now: now).map(\.label) == ["1/4"])
    }

    @Test func anUndatedTaskStillShowsItsPlannedSteps() throws {
        var (now, task, plan) = try TaskDayPlanTests.sample()
        task.dueAt = nil
        plan.spread?[0].dueAt = nil
        let days = UpcomingDay.schedule(tasks: [task], plan: plan, now: now)
        #expect(days.map(\.label) == ["明日", "1/2"])
        #expect(days[1].entries.first?.kind == .action("図を直す", tentative: false))
    }

    @MainActor @Test func stalePlansExpireAtFourAndAfterAFailedRefresh() throws {
        let (now, task, plan) = try TaskDayPlanTests.sample()
        let four = try #require(Timestamp.parse("2026-12-31T04:00:00+09:00"))
        let before = UpcomingDay.schedule(tasks: [task], plan: plan, now: four.addingTimeInterval(-1))
        #expect(before.first?.label == "明日")
        #expect(UpcomingDay.schedule(tasks: [task], plan: plan, now: four).map(\.id) == ["2027-01-04"])
        let store = try #require(SampleData.store(server: SampleServer(now: now)))
        store.tasks = [task]
        store.plan = plan
        store.plan?.capacity = PlanCapacity(level: "good", basis: [], missing: [], uncertain: false)
        #expect(store.capacity.word == "余裕あり")
        store.planFailed = true
        #expect(store.upcomingDays.map(\.id) == ["2027-01-04"])
        #expect(store.capacity.summary == nil)
    }
}
