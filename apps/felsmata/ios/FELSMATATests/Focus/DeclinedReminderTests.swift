import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct DeclinedReminderTests {
    @Test func decliningPinnedWorkSuppressesAnUnlinkedAlarmButKeepsThePromise() async throws {
        let store = try #require(SampleData.store(scene: .usual))
        await store.load()
        let now = store.sources.now()
        let piece = try #require(store.nowCard.piece)
        var row = try #require(store.taskRows.first { $0.id == piece.taskId })
        row.plannedAt = now.addingTimeInterval(300)
        let before = FocusReminders.reminders(plan: nil, tasks: store.reminderRows([row], at: now), now: now)
        let alarm = try #require(before.first)
        #expect(alarm.start.nodeID == nil)
        #expect(store.focusTarget(from: alarm.start)?.taskID == row.id)
        store.replies.decline(piece.actionId, now: now)
        #expect(store.focusTarget(from: alarm.start) == nil)
        #expect(!store.maySuggest(alarm.start, at: now))
        #expect(store.reminderRows([row], at: now).isEmpty)
        #expect(store.maySuggest(alarm.start, at: now.addingTimeInterval(DayReplies.replyDuration)))
        row.plannedAt = now.addingTimeInterval(DayReplies.replyDuration + 60)
        #expect(store.reminderRows([row], at: now) == [row])
        row.plannedAt = nil
        store.planFailed = true
        #expect(store.reminderRows([row], at: now).isEmpty)
    }

    @Test func refusalDoesNotSilenceAnotherTaskOrStep() async throws {
        let store = try #require(SampleData.store(scene: .usual))
        await store.load()
        let now = store.sources.now()
        let piece = try #require(store.nowCard.piece)
        let other = try #require(store.tasks.first { !$0.isDone && $0.id != piece.taskId })
        store.replies.decline(piece.actionId, now: now)
        #expect(store.maySuggest(.init(taskID: other.id), at: now))
        #expect(store.maySuggest(.init(taskID: piece.taskId, nodeID: UUID()), at: now))
        #expect(!store.maySuggest(.init(taskID: piece.taskId, nodeID: piece.actionId), at: now))
    }
}
