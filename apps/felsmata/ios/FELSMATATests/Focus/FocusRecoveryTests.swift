import ActivityKit
import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct FocusRecoveryTests {
    @Test func aBreakCanOnlyReuseAnActiveOrStaleActivity() {
        #expect(FocusLiveActivity.canUpdate(.active))
        #expect(FocusLiveActivity.canUpdate(.stale))
        #expect(!FocusLiveActivity.canUpdate(.ended))
        #expect(!FocusLiveActivity.canUpdate(.dismissed))
    }

    @Test(.timeLimit(.minutes(1)), arguments: [false, true])
    func restoringCompletionAndLoadingTheListCannotOverwriteEachOther(saveFirst: Bool) async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        await sample.load()
        let (task, action) = try #require(sample.nextAction)
        let patch = "PATCH /v1/nodes/\(action.id.uuidString.lowercased())"
        let list = "GET /v1/tasks"
        let started = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        defer { release.continuation.finish() }
        var api = sample.api
        api.transport = { request in
            let route = "\(request.httpMethod ?? "") \(request.url?.path ?? "")"
            if saveFirst && route == patch {
                started.continuation.finish()
                for await _ in release.stream {}
            }
            let response = try await server.respond(to: request)
            if !saveFirst && route == list {
                started.continuation.finish()
                for await _ in release.stream {}
            }
            return response
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        store.focusTracker.start(.init(taskID: task.id, nodeID: action.id), at: .now)
        let loading: Task<Void, Never>
        let saving: Task<Void, Never>
        if saveFirst {
            store.focusTracker.apply(.done, at: .now)
            saving = try #require(store.restoreFocus())
            for await _ in started.stream {}
            let queued = AsyncStream<Void>.makeStream()
            loading = Task {
                queued.continuation.finish()
                await store.load()
            }
            for await _ in queued.stream {}
        } else {
            loading = Task { await store.load() }
            for await _ in started.stream {}
            saving = try #require(store.handleFocus(.done))
        }
        release.continuation.finish()
        await loading.value
        await saving.value
        await store.focusTracker.flush()?.value
        #expect(store.isLoaded && !store.savingFocusAction)
        #expect(store.focusedAction?.done == true)
        #expect(store.focusTracker.session?.needsActionSave == false)
        let requests = await server.requests.filter { $0 == patch || $0 == list }
        #expect(requests == (saveFirst ? [list, patch, list] : [list, list, patch]))
    }

    @Test(arguments: [false, true])
    func deletionOnAnotherDeviceEndsTheSaveAfterReload(entireTask: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let (task, action) = try #require(store.nextAction)
        store.startFocus(on: task.id, nodeID: action.id)
        let path = entireTask ? "/v1/tasks/\(task.id)" : "/v1/nodes/\(action.id)"
        try await store.api.delete(path)
        await store.handleFocus(.done)?.value
        await store.focusTracker.flush()?.value
        #expect(await server.requests.contains("GET /v1/tasks/\(task.id.uuidString.lowercased())"))
        #expect((store.task(task.id) == nil) == entireTask)
        #expect(store.focusedAction == nil)
        #expect(store.focusTracker.session?.needsActionSave == false)
        #expect(store.saveFocusedAction() == nil)
        #expect(store.cheerCount == 0)
        #expect(store.nextAction?.action.id != action.id)
    }

    @Test(arguments: [false, true])
    func missingNodeNeedsConfirmationFromTheLatestTree(reloadFails: Bool) async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        var api = sample.api
        api.transport = { request in
            if request.httpMethod == "PATCH" {
                throw APIClient.Failure.server(status: 404, code: "node_not_found")
            }
            if reloadFails, request.url?.path.hasPrefix("/v1/tasks/") == true { throw APIClient.Failure.offline }
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        let (task, action) = try #require(store.nextAction)
        store.startFocus(on: task.id, nodeID: action.id)
        await store.handleFocus(.done)?.value
        await store.focusTracker.flush()?.value
        #expect(store.focusedAction?.done == false)
        #expect(store.focusTracker.session?.needsActionSave == true)
        #expect(!store.savingFocusAction)
    }

    @Test(arguments: [false, true])
    func completedTaskDoesNotNeedAnotherPatch(actionRemoved: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let (task, action) = try #require(store.nextAction)
        store.startFocus(on: task.id, nodeID: action.id)
        var row: TaskDTO = try await store.api.get("/v1/tasks/\(task.id)")
        row.status = "done"
        row.completedAt = nil
        if actionRemoved { row.fmTaskNodes?.removeAll { $0.id == action.id } }
        store.mergeTasks([row])
        await store.handleFocus(.done)?.value
        await store.focusTracker.flush()?.value
        #expect(store.focusTracker.session?.needsActionSave == false)
        #expect(store.saveFocusedAction() == nil)
        #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/nodes/") }.isEmpty)
        var completed = try #require(store.task(task.id))
        #expect(completed.actions.allSatisfy { $0.done })
        #expect(completed.completedAt == nil)
        if !actionRemoved {
            #expect(store.focusedAction?.doneAt == nil)
            completed.setAction(action.id, done: false)
            #expect(completed.pendingAction(action.id) != nil)
            #expect(completed.progress.done == completed.progress.total - 1)
        }
    }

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
        let restoredSave = store.restoreFocus()
        #expect(store.showsFocus)
        await store.load()
        await restoredSave?.value
        #expect(!store.isLoaded && store.failed)
        #expect(!store.savingFocusAction)
        #expect(store.showsFocus)
        #expect(store.focusTitles == .init(task: task.title, action: action.title))
        if pendingSave {
            #expect(store.focusTracker.session?.needsActionSave == true)
        } else {
            #expect(store.watchActionTitle == "\(action.title)・25分")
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
