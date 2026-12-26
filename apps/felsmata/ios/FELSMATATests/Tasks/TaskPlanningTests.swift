import Foundation
import Testing
@testable import FELSMATA

struct TaskPlanningTests {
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

    @Test func detailsPreferThePlanAndExcludePausedSteps() throws {
        var task = goal("発表", dueAt: due)
        var plan = plan(for: task, days: [.init(date: "2026-12-13", actionCount: 2)])
        let first = try #require(task.actions.first)
        let last = try #require(task.actions.last)
        let pieces = [last, first].enumerated().map { index, node in
            DayDecision.Piece(actionId: node.id, taskId: task.id, title: node.title,
                              start: Double(index) * 600_000, end: Double(index + 1) * 600_000)
        }
        plan.decision?.blocks = Array(pieces.reversed())
        #expect(task.nextStep(in: plan.decision, excluding: [])?.id == last.id)
        plan.decision?.next = .start(pieces[1])
        #expect(task.nextStep(in: plan.decision, excluding: [])?.title == first.title)
        #expect(task.nextStep(in: plan.decision, excluding: [first.id])?.title == last.title)
        #expect(task.nextStep(in: plan.decision, excluding: [last.id, first.id]) == nil)
        task.setAction(first.id, done: true, now: now)
        #expect(task.nextStep(in: plan.decision, excluding: [])?.title == last.title)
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
