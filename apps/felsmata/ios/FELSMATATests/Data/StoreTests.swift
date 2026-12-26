import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct StoreTests {
    @Test func decomposeFailureTracksTheLatestTaskResponse() throws {
        let store = try #require(SampleData.store())
        let id = UUID()
        var fields: [String: Any] = [
            "id": id.uuidString, "title": "資料を読む", "goal": "", "load": "normal",
            "status": "open", "source": "call", "created_at": "2026-12-09T00:00:00Z", "fm_task_steps": [],
        ]
        let responses: [Bool?] = [nil, true, false]
        for flag in responses {
            fields["decompose_failed"] = flag
            let data = try JSONSerialization.data(withJSONObject: fields)
            let row = try APIClient.decoder.decode(TaskDTO.self, from: data)
            #expect(row.decomposeFailed == flag)
            store.mergeTasks([row])
            #expect(store.task(id)?.decomposeFailed == (flag ?? false))
        }
    }

    @Test func loadsTasksAndInboxFromTheServer() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        #expect(store.isLoaded)
        #expect(store.inbox.count == 2)
        #expect(store.tasks.count == 3)
        #expect(store.nextAction != nil)
        #expect(store.metrics.last { $0.day == Timestamp.day(store.sources.now()) }?.score != nil)
    }

    @Test func chipCountsTrackTheLastActionAndExcludeInbox() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.tasks.first { $0.actions.count == 1 })
        let action = try #require(task.actions.first(where: { !$0.done }))
        func counts() -> [Int] {
            let listing = TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now)
            return TaskState.allCases.map { listing.count(for: $0) }
        }
        #expect(counts() == [2, 1, 0])
        store.toggle(action: action.id, in: task.id)
        #expect(counts() == [1, 1, 1])
        let undo = try #require(store.toggle(action: action.id, in: task.id))
        #expect(counts() == [2, 1, 0])
        await undo.value
        await store.load()
        #expect(store.task(task.id)?.actions.first(where: { !$0.done }) == action)
        #expect(counts() == [2, 1, 0])
        #expect(store.inbox.count == 2)
    }

    @Test(arguments: [false, true]) func swipeKeepsItsPositionUntilUndoOrExpiry(waitForSave: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let card = try #require(store.tasks.first { $0.state == .inProgress })
        func listing(_ retained: TaskListing.CardPosition? = nil) -> TaskListing {
            TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now, retained: retained)
        }
        let position = try #require(listing().sections.compactMap { $0.position(of: card) }.first)
        let save = try #require(store.complete(card.id))
        if waitForSave { await save.value }
        #expect(store.task(card.id)?.doneCount == card.actions.count)
        #expect(listing(position).displayedCompletion == position)
        #expect(listing(position).sections.first { $0.kind == position.kind }?.tasks[position.index].id == card.id)
        #expect(listing().sections.last?.kind == .done)
        #expect(listing().sections.last?.tasks.map(\.id) == [card.id])
        let done = try #require(store.task(card.id))
        let undo = try #require(store.complete(card.id, undo: done.actionsToReopen(retained: position)))
        #expect(listing(position).displayedCompletion == nil)
        #expect(store.task(card.id)?.actions == card.actions)
        await undo.value
        await store.load()
        #expect(store.task(card.id) == card)
        #expect(listing().count(for: .done) == 0)
        #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/tasks/") }.count == 2)
    }

    @Test(arguments: [false, true])
    func reopeningAfterExpirySurvivesReload(completedByActions: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let card = try #require(store.tasks.first { $0.state == .inProgress })
        if completedByActions {
            for action in card.actions where !action.done {
                let save = try #require(store.toggle(action: action.id, in: card.id))
                await save.value
            }
        } else {
            let save = try #require(store.complete(card.id))
            await save.value
        }
        await store.load()
        let done = try #require(store.task(card.id))
        try #require(done.isDone)
        let reopen = try #require(store.complete(card.id, undo: done.actionsToReopen(retained: nil)))
        #expect(store.task(card.id)?.isDone == false)
        await reopen.value
        await store.load()
        let reopened = try #require(store.task(card.id))
        #expect(!reopened.isDone)
        #expect(reopened.completedAt == nil)
        if completedByActions {
            #expect(reopened.doneCount == card.actions.count - 1)
            #expect(reopened.actions.first(where: { !$0.done })?.id == card.actions.last?.id)
        } else {
            #expect(reopened.actions == card.actions)
            #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/nodes/") }.isEmpty)
        }
    }

    @Test(arguments: [false, true]) func rollsBackCompletionWhenThePatchAndReloadFail(direct: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        #expect(store.isLoaded && !store.failed)
        let task = try #require(store.tasks.first { $0.actions.count == 1 })
        let action = try #require(task.actions.first(where: { !$0.done }))
        func completedCount() -> Int {
            TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now).count(for: .done)
        }
        let before = completedCount()
        await server.disconnect()

        let write = try #require(direct ? store.complete(task.id) : store.toggle(action: action.id, in: task.id))
        #expect(store.task(task.id)?.isDone == true)
        #expect(completedCount() == before + 1)
        await write.value

        #expect(store.failed && store.failureNote == "通信できない")
        #expect(store.task(task.id)?.isDone == false)
        #expect(store.task(task.id)?.actions.first(where: { !$0.done }) == action)
        #expect(completedCount() == before)
        let requests = await server.requests
        let target = direct ? "tasks/\(task.id)" : "nodes/\(action.id)"
        #expect(requests.contains("PATCH /v1/\(target.lowercased())"))
    }

    @Test func lastActionFinishedInFocusCanBeUndoneOnItsOriginalCard() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.tasks.first { $0.actions.count == 1 })
        func listing(retained: TaskListing.CardPosition? = nil) -> TaskListing {
            TaskListing(tasks: store.tasks, category: nil, state: task.state, now: .now, retained: retained)
        }
        let origin = try #require(listing().sections.compactMap { $0.position(of: task) }.first)
        store.startFocus(from: FocusReminders.Start(taskID: task.id))
        let focus = try #require(store.focus)
        #expect(listing(retained: origin).displayedCompletion == nil)
        let finish = try #require(store.handleFocus(.done))
        await finish.value
        store.handleFocus(.stop)
        let result = listing(retained: origin)
        #expect(result.displayedCompletion == origin)
        let section = try #require(result.sections.first { $0.kind == origin.kind })
        #expect(section.tasks.dropFirst(origin.index).first?.id == task.id)
        let undo = try #require(store.toggle(action: focus.nodeID, in: focus.taskID))
        await undo.value
        #expect(store.task(task.id)?.isDone == false)
    }

    @Test func keepsTheReasonWhenTheFirstLoadFails() async throws {
        let store = try #require(SampleData.store(offline: true))
        await store.load()
        #expect(!store.isLoaded)
        #expect(store.failed)
        #expect(store.failureNote == "通信できない")
    }

    @Test func deniedMicrophoneStopsCallStartupAndRecordsElapsedTime() async throws {
        let store = try #require(SampleData.store())
        let session = CallSession(kind: .manual, store: store)
        await session.start { false }
        let failure = try #require(session.startFailure)
        #expect(session.phase == .failed)
        #expect(failure.reason == .micDenied)
        #expect(failure.stage == .microphone)
        #expect(failure.elapsedMilliseconds >= 0)
    }
}
