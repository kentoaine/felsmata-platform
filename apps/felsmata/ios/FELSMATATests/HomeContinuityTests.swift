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
        let days = store.upcomingDays
        #expect(days.first?.label == "明日")
        #expect(days.first?.entries.first?.kind == .action("下書きをする（続き）", tentative: false))
        store.plan?.spread?[0].days[0].steps = nil
        #expect(store.upcomingDays.map(\.label) == ["1/4"])
        store.planFailed = true
        #expect(store.upcomingDays.map(\.label) == ["1/4"])
    }

    @Test func aDayWithoutAvailableWorkDoesNotHideTheShortfall() async throws {
        let server = SampleServer(now: SampleScene.short.now(), scene: .short)
        let store = try #require(SampleData.store(server: server, scene: .short))
        await store.load()
        let risk = try #require(store.shortage)
        let task = try #require(store.task(risk.taskId))
        let text = HomeCopy.shortage(risk, title: task.title, now: store.sources.now())
        #expect(text.detail.contains(ClockTime.duration(minutes: risk.shortageMinutes)))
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

    @Test func capacityOpensWithoutLeavingToday() throws {
        let store = try #require(SampleData.store(server: SampleServer()))
        store.tab = .home
        store.showCapacity()
        #expect(store.showsCapacity)
        #expect(store.tab == .home)
        #expect(store.activeCall == nil)
    }
}
