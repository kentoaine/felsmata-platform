import Foundation
import Testing
@testable import FELSMATA

struct TaskDayPlanTests {
    let now: Date
    let task: TaskItem
    let plan: DayPlanDTO

    init() throws {
        (now, task, plan) = try Self.sample()
    }

    static func sample() throws -> (now: Date, task: TaskItem, plan: DayPlanDTO) {
        let now = try #require(Timestamp.parse("2026-12-30T15:00:00+09:00"))
        let due = try #require(Timestamp.parse("2027-01-04T23:59:00+09:00"))
        let draft = TaskNode(id: UUID(), title: "下書きをする", isAction: true, position: 1)
        let revise = TaskNode(id: UUID(), title: "図を直す", isAction: true, position: 0)
        let send = TaskNode(id: UUID(), title: "送る", isAction: true, position: 2)
        let task = TaskItem(id: UUID(), title: "資料を作る", dueAt: due, isPlannedToday: true, category: "",
                            statusIsDone: false, tree: TaskTree([draft, revise, send]))
        let days = [
            SpreadDayDTO(date: "2027-01-02", actionCount: 1, minutes: 10, steps: [
                .init(actionId: revise.id, minutes: 10, continued: false)
            ]),
            SpreadDayDTO(date: "2026-12-30", actionCount: 1, minutes: 20, steps: [
                .init(actionId: draft.id, minutes: 20, continued: false)
            ]),
            SpreadDayDTO(date: "2026-12-31", actionCount: 0, minutes: 10, steps: [
                .init(actionId: draft.id, minutes: 10, continued: true)
            ])
        ]
        let spread = SpreadDTO(taskId: task.id, dueAt: due, remainingActions: 3, days: days,
                               unplacedActions: 1, horizonComplete: true, unplacedMinutes: 15)
        let plan = DayPlanDTO(date: Timestamp.planDay(now), level: "steady", blocks: [], events: [],
                              windDownAt: now, bedtimeAt: now, sleepDebtMinutes: 0, spread: [spread])
        return (now, task, plan)
    }

    @Test func onlyConfirmedStartDaysForCurrentUnstartedTasksAppearFirst() throws {
        let due = try #require(task.dueAt)
        var current = plan
        current.decision = DayDecision(
            outlooks: [.init(taskId: task.id, dueAt: due.timeIntervalSince1970 * 1000, outlook: .ok)],
            startBy: [.init(taskId: task.id, day: plan.date, state: .today)])
        #expect(current.startDay(for: task)?.text == "今日が始める日")
        var other = task
        other.dueAt = now.addingTimeInterval(3600)
        #expect(current.startDay(for: other) == nil)
        let urgent = TaskItem(id: UUID(), title: "今日の作業", dueAt: other.dueAt, isPlannedToday: true, category: "",
                              statusIsDone: false, tree: TaskTree([TaskNode(id: UUID(), title: "確認する", isAction: true, position: 0)]))
        let listing = TaskListing(tasks: [urgent, task], category: nil, state: nil, now: now, plan: current)
        #expect(listing.sections.first?.tasks.map(\.id) == [task.id, urgent.id])
        var started = task
        started.nodes[0].doneAt = now
        #expect(current.startDay(for: started) == nil)
        for state in [DayDecision.StartBy.State.started, .unknown] {
            current.decision?.startBy = [.init(taskId: task.id, day: nil, state: state)]
            #expect(current.startDay(for: task) == nil)
        }
    }

    @Test func datedRowsFollowTheAllocationAndResolveCurrentLocalNames() throws {
        var renamed = task
        renamed.nodes[0].title = "構成を書く"
        let schedule = try #require(TaskDayPlan(task: renamed, plan: plan, now: now))
        #expect(schedule.rows.map(\.day) == ["今日", "明日", "1/2"])
        #expect(schedule.rows.map(\.text) == ["構成を書く", "構成を書く（続き）", "図を直す"])
        #expect(schedule.unplaced == "未配置 1個")
        #expect(!schedule.isPartial)
    }

    @Test func thePlanDayChangesAtFourInJapan() throws {
        let four = try #require(Timestamp.parse("2026-12-31T04:00:00+09:00"))
        let early = try #require(TaskDayPlan(task: task, plan: plan, now: four.addingTimeInterval(-1)))
        #expect(early.rows.first?.day == "今日")
        #expect(TaskDayPlan(task: task, plan: plan, now: four) == nil)
    }

    @Test func staleOrUnidentifiedWorkNeverGetsAnActionName() {
        var changed = task
        changed.dueAt = now.addingTimeInterval(86_400)
        #expect(TaskDayPlan(task: changed, plan: plan, now: now) == nil)
        changed = task
        changed.nodes[0].doneAt = now
        #expect(TaskDayPlan(task: changed, plan: plan, now: now) == nil)
        var stale = plan
        stale.spread?[0].remainingActions = 2
        #expect(TaskDayPlan(task: changed, plan: stale, now: now) == nil)
        stale = plan
        stale.spread?[0].days[0].steps?[0].actionId = UUID()
        #expect(TaskDayPlan(task: task, plan: stale, now: now) == nil)
        stale = plan
        stale.spread?[0].days[0].steps = nil
        #expect(TaskDayPlan(task: task, plan: stale, now: now) == nil)
        #expect(TaskDayPlan(task: task, plan: nil, now: now) == nil)
        #expect(TaskDayPlan(task: task, plan: plan, now: now, paused: true) == nil)
    }

    @Test func inconsistentStartsAndMissingPartsDoNotProduceAForecast() {
        var changed = plan
        changed.spread?[0].days[0].actionCount = 2
        #expect(TaskDayPlan(task: task, plan: changed, now: now) == nil)
        changed = plan
        changed.spread?[0].days[2].steps?[0].continued = false
        #expect(TaskDayPlan(task: task, plan: changed, now: now) == nil)
        changed = plan
        changed.spread?[0].unplacedActions = 0
        #expect(TaskDayPlan(task: task, plan: changed, now: now) == nil)
        changed = plan
        changed.spread?[0].days[0].steps?[0].minutes = 0
        #expect(TaskDayPlan(task: task, plan: changed, now: now) == nil)
    }

    @Test(arguments: ["2026-12-29", "2026-12-32", "2027-01-05", "2026-12-30"])
    func skipsPlansWithOldInvalidLateOrDuplicateDays(_ day: String) {
        var changed = plan
        changed.spread?[0].days[0].date = day
        #expect(TaskDayPlan(task: task, plan: changed, now: now) == nil)
    }

    @Test func unfinishedWorkDoesNotBecomeAnotherActionOrAFirmDeadline() throws {
        var split = plan
        let send = try #require(task.actions.last)
        split.spread?[0].days[0].steps?.append(.init(actionId: send.id, minutes: 5, continued: false))
        split.spread?[0].days[0].minutes = 15
        split.spread?[0].days[0].actionCount = 2
        split.spread?[0].unplacedActions = 0
        split.spread?[0].horizonComplete = false
        let schedule = try #require(TaskDayPlan(task: task, plan: split, now: now))
        #expect(schedule.rows.map(\.text) == ["下書きをする", "下書きをする（続き）", "図を直す", "送る"])
        #expect(schedule.unplaced == "続きの日程は未定です")
        #expect(schedule.isPartial)
    }

    @Test func noAssignmentDoesNotPutWorkOnTheDeadline() throws {
        var empty = plan
        empty.spread?[0].days = []
        empty.spread?[0].unplacedActions = 3
        let schedule = try #require(TaskDayPlan(task: task, plan: empty, now: now))
        #expect(schedule.rows.isEmpty)
        #expect(schedule.unplaced == "未配置 3個")
    }
}
