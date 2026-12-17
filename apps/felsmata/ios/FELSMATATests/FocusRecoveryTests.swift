import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct FocusRecoveryTests {
    @Test(arguments: [false, true])
    func offlineFocusRemainsAccessibleWithoutTheTaskList(pendingSave: Bool) async throws {
        let store = try #require(SampleData.store(offline: true))
        defer { store.focusTracker.detach() }
        let action = TaskNode(id: UUID(), title: "図を描く", isAction: true, position: 0)
        let task = TaskItem(id: UUID(), title: "資料", isPlannedToday: false, category: "",
                            statusIsDone: false, tree: TaskTree([action]))
        store.tasks = [task]
        store.startFocus(on: task.id, nodeID: action.id)
        if pendingSave { await store.handleFocus(.done)?.value }

        store.tasks = []
        store.restoreFocus()
        #expect(store.showsFocus)
        await store.load()
        #expect(!store.isLoaded && store.failed)
        #expect(store.showsFocus)
        #expect(store.focusTitles == .init(task: task.title, action: action.title))
        if pendingSave {
            #expect(store.focusTracker.session?.needsActionSave == true)
        } else {
            #expect(store.watchActionTitle == action.title)
            store.handleFocus(.pause)
            #expect(store.focusTracker.session?.phase == .paused)
        }
        store.handleFocus(.stop)
        #expect(!store.showsFocus)
    }

    @Test func onboardingDoesNotPresentFocus() async throws {
        let store = try #require(SampleData.store(onboarded: false))
        await store.load()
        let (task, action) = try #require(store.nextAction)
        store.startFocus(on: task.id, nodeID: action.id)
        #expect(store.focus != nil)
        #expect(store.needsOnboarding && !store.showsFocus)
        store.handleFocus(.stop)
        await store.focusTracker.flush()?.value
    }
}
