import SwiftUI
import Testing
import XCTest
@testable import FELSMATA

@MainActor
struct TaskDayPlanUITests {
    @Test func offersManualSplitOnlyForTheRequestedAction() throws {
        let (now, task, plan) = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: now)))
        let node = try #require(task.actions.first)
        store.tasks = [task]
        store.plan = plan
        store.plan?.decision = DayDecision(breakdownSuggestions: [
            .init(taskId: task.id, actionId: node.id), .init(taskId: UUID(), actionId: node.id)
        ])
        let details = TaskDetails(task: task, beforeEditingActions: {})
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(details, height: 1200)
        defer { window.isHidden = true }
        let buttons = accessibilityElements(in: host.view).filter { $0.accessibilityLabel == "分け直す" }
        #expect(buttons.count == 1)
        #expect(buttons.first?.accessibilityHint == node.title)
        #expect(store.task(task.id)?.actions.count == task.actions.count)
    }

    @Test(arguments: [false, true])
    func taskCardShowsOneStartDate(largeText: Bool) throws {
        let (now, task, plan) = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: now)))
        let due = try #require(task.dueAt)
        store.tasks = [task]
        store.plan = plan
        store.plan?.decision = DayDecision(
            outlooks: [.init(taskId: task.id, dueAt: due.timeIntervalSince1970 * 1000, outlook: .ok)],
            startBy: [.init(taskId: task.id, day: "2027-01-02", state: .ahead)])
        let card = TaskCard(task: task, isOpen: false, undo: nil, swipe: .constant(.closed), toggle: {}, retain: {})
            .environment(store)
            .environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(card, height: 750)
        defer { window.isHidden = true }
        let labels = accessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(labels.filter { $0 == "1/2 に始める" }.count == 1)
    }

    @Test(arguments: [false, true])
    func dayPlanReadsTheDateWithEachActionAndDisclosesTheRest(largeText: Bool) async throws {
        let fixture = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: fixture.now)))
        let send = try #require(fixture.task.actions.last)
        store.tasks = [fixture.task]
        store.plan = fixture.plan
        store.plan?.spread?[0].days.append(.init(date: "2027-01-03", actionCount: 1, minutes: 15,
                                               steps: [.init(actionId: send.id, minutes: 15, continued: false)]))
        store.plan?.spread?[0].unplacedActions = 0
        store.plan?.spread?[0].unplacedMinutes = 0
        let details = TaskDetails(task: fixture.task, beforeEditingActions: {})
            .environment(store)
            .environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(details, height: 1600)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let labels = elements.compactMap(\.accessibilityLabel)
        #expect(labels.contains("今日、下書きをする"))
        #expect(labels.contains("明日、下書きをする（続き）"))
        #expect(labels.contains("1/2、図を直す"))
        #expect(!labels.contains("1/3、送る"))
        let more = try #require(elements.first { $0.accessibilityLabel == "ほか1件" })
        try #require(more.accessibilityActivate())
        let visible = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            accessibilityElements(in: host.view).contains { $0.accessibilityLabel == "1/3、送る" }
        }, object: nil)
        let result = await XCTWaiter.fulfillment(of: [visible], timeout: 3)
        #expect(result == .completed)
    }

    @Test(arguments: [false, true])
    func failedRefreshLeavesEditableActionsWithoutOldDayLabels(planFailed: Bool) throws {
        let fixture = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: fixture.now)))
        store.tasks = [fixture.task]
        store.plan = fixture.plan
        store.planFailed = planFailed
        store.failed = !planFailed
        let details = TaskDetails(task: fixture.task, beforeEditingActions: {})
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(details, height: 750)
        defer { window.isHidden = true }
        let labels = accessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(!labels.contains("今日、下書きをする"))
        #expect(!labels.contains("日ごとの見込み"))
        #expect(labels.contains("下書きをする"))
    }
}
