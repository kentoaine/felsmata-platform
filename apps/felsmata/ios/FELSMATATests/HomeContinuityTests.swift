import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct HomeContinuityTests {
    @Test func homeShowsTheNextDayAndActionWhenTheDatesAreVerified() throws {
        let fixture = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: fixture.now)))
        store.tasks = [fixture.task]
        store.plan = fixture.plan
        let goal = try #require(store.taskHorizon.featured)
        #expect(store.horizonLine(goal) == "仮案　明日　下書きをする（続き）")
        store.plan?.spread?[0].days[0].steps = nil
        #expect(store.horizonLine(goal) == goal.summary)
        store.planFailed = true
        let stale = try #require(store.taskHorizon.featured)
        #expect(store.horizonLine(stale) == TaskHorizon.State.refreshing.message)
    }

    @Test func aDayWithoutAvailableWorkDoesNotHideTheShortfall() async throws {
        let server = SampleServer(now: SampleScene.short.now(), scene: .short)
        let store = try #require(SampleData.store(server: server, scene: .short))
        await store.load()
        let risk = try #require(store.shortage)
        let goal = try #require(store.taskHorizon.goals.first { $0.id == risk.taskId })
        #expect(store.horizonLine(goal).contains(ClockTime.duration(minutes: risk.shortageMinutes)))
        let ended = NowCard.clear(hasOpenTasks: true)
        #expect(HomeCopy.line(for: ended, deadlineAtRisk: true) != HomeCopy.line(for: ended))
        #expect(HomeCopy.line(for: .windDown, deadlineAtRisk: true) == HomeCopy.line(for: .windDown))
    }

    @Test func staleAndPausedAllocationsAreHiddenFromTheList() throws {
        let fixture = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: fixture.now)))
        let task = fixture.task
        store.tasks = [task]
        store.plan = fixture.plan
        #expect(store.visibleSpread(for: task) != nil)
        store.planFailed = true
        #expect(store.visibleSpread(for: task) == nil)
        store.planFailed = false
        store.failed = true
        #expect(store.visibleSpread(for: task) == nil)
        store.failed = false
        store.plan?.date = "2022-02-02"
        #expect(store.visibleSpread(for: task) == nil)
        store.plan = fixture.plan
        store.plan?.spread?[0].remainingActions = 0
        #expect(store.visibleSpread(for: task) == nil)
        store.plan = fixture.plan
        store.replies.setPaused(true, taskID: task.id, at: fixture.now)
        #expect(store.visibleSpread(for: task) == nil)
        store.plan?.spread?[0].days.removeAll { $0.date == Timestamp.planDay(fixture.now) }
        #expect(store.visibleSpread(for: task) != nil)
    }

    @Test func paceOpensInsideCondition() throws {
        let store = try #require(SampleData.store(server: SampleServer()))
        store.tab = .condition
        store.showCapacity()
        #expect(store.showsCapacity)
        #expect(store.tab == .condition)
        #expect(store.activeCall == nil)
    }
}
