import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct TaskTreeStoreTests {
    @Test func emptyGeneratedGoalCanBeRefilledOrRemovedWhileSkippedPhaseStaysHidden() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.nextAction?.task)
        let goal = try #require(task.nodes.first { $0.origin == "ai" && $0.title == "本文" })
        let child = try #require(task.actions.first { $0.parentId == goal.id })
        #expect(task.tree.unfinishedGoals.isEmpty)
        try await store.editTree(.delete(child.id), in: task.id)
        let empty = try #require(store.task(task.id)?.tree)
        #expect(empty.unfinishedGoals.map(\.id) == [goal.id])
        #expect(empty.progress.total == task.progress.total - 1)
        let replacement = NewTaskNode(parentId: goal.id, title: "要点を書く", isAction: true)
        try await store.editTree(.add(replacement), in: task.id)
        let refilled = try #require(store.task(task.id)?.tree)
        #expect(refilled.unfinishedGoals.isEmpty)
        #expect(refilled.branch(through: goal.id).contains(goal.id))
        let added = try #require(refilled.actions.first { $0.parentId == goal.id })
        try await store.editTree(.delete(added.id), in: task.id)
        try await store.editTree(.delete(goal.id), in: task.id)
        let final = try #require(store.task(task.id)?.tree)
        #expect(!final.nodes.contains { $0.id == goal.id })
        #expect(final.unfinishedGoals.isEmpty)
    }

    @Test func sampleUsesOneRowPerActionAndDoesNotChooseANewNextActionLocally() async throws {
        let now = try #require(Timestamp.parse("2026-12-11T10:00:00+09:00"))
        let server = SampleServer(now: now)
        let store = try #require(SampleData.store(server: server))
        await store.load()
        store.rebuild(now: now)
        let first = try #require(store.nextAction)
        let rows = store.timeline.filter { $0.kind == .task }
        #expect(rows.count == 3)
        #expect(rows.map(\.isAgreed) == [true, false, false])
        #expect(rows.map(\.isNext) == [true, false, false])
        #expect(rows.first?.target?.nodeID == first.action.id)
        #expect(Set(rows.compactMap(\.target?.nodeID)).count == 3)
        #expect(store.plan?.actionCount == 3)
        #expect(first.task.progress == ActionProgress(done: 1, total: 4))
        #expect(store.plan?.spread?.first?.todayActions == 1)
        #expect(store.plan?.spread?.first?.remainingActions == 3)
        store.plan?.nextAction = nil
        #expect(store.nextAction == nil)
        #expect(store.watchActionTitle == nil)
    }

    @Test func sampleRoundTripsGoalActionTitleOrderAndLeafDeletion() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let task = try #require(store.nextAction?.task)
        let id = task.id
        try await store.editTree(.root(title: "資料", goal: "資料を渡した。"), in: id)
        #expect(store.task(id)?.goal == "資料を渡した。")
        #expect(store.task(id)?.title == "資料")
        let goal = NewTaskNode(parentId: nil, title: "図版", isAction: false, doneCriteria: "図が読める。")
        let added = try await store.editTree(.add(goal), in: id)
        let parent = try #require(added.fmTaskNodes?.first { $0.title == "図版" })
        #expect(store.task(id)?.tree.rows.contains { $0.id == parent.id } == false)
        let action = NewTaskNode(parentId: parent.id, title: "ラベルを付ける", isAction: true)
        let updated = try await store.editTree(.add(action), in: id)
        let leaf = try #require(updated.fmTaskNodes?.first { $0.parentId == parent.id })
        #expect(store.task(id)?.progress.total == task.progress.total + 1)
        let patch = TaskNodePatch(title: "グラフ", doneCriteria: "軸に単位がある。", position: 0)
        try await store.editTree(.edit(parent.id, patch), in: id)
        let first = try #require(store.task(id)?.tree.rows.first)
        #expect(first.node.title == "グラフ" && first.node.doneCriteria == patch.doneCriteria)
        #expect(first.progress == ActionProgress(done: 0, total: 1))
        #expect(store.nextAction?.action.id == leaf.id)
        try await store.editTree(.edit(leaf.id, TaskNodePatch(title: "単位を入れる")), in: id)
        #expect(store.nextAction?.action.title == "単位を入れる")
        let save = try #require(store.toggle(action: leaf.id, in: id))
        await save.value
        #expect(store.task(id)?.tree.rows.first?.progress.done == 1)
        let undo = try #require(store.toggle(action: leaf.id, in: id))
        await undo.value
        #expect(store.task(id)?.tree.rows.first?.progress.done == 0)
        try await store.editTree(.delete(leaf.id), in: id)
        #expect(store.task(id)?.tree.rows.contains { $0.id == parent.id } == false)
        #expect(store.task(id)?.progress == task.progress)
        try await store.editTree(.delete(parent.id), in: id)
        #expect(store.task(id)?.nodes.contains { $0.id == parent.id } == false)
        let requests = await server.requests
        #expect(requests.contains("DELETE /v1/nodes/\(leaf.id.uuidString.lowercased())"))
        #expect(requests.contains("GET /v1/tasks/\(id.uuidString.lowercased())"))
        #expect(!requests.contains { $0.contains("/steps/") })
    }

    @Test func lastActionConflictReloadsTheTreeAndPlanAndPreventsASecondDelete() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let (task, action) = try #require(store.nextAction)
        try #require(task.tree.hasPendingAction(excluding: action.id))

        for other in task.actions where !other.done && other.id != action.id {
            _ = try await TaskProgress.action(other.id, true).save(in: task.id, api: store.api)
        }
        let conflict = APIClient.Failure.server(status: 409, code: "last_action")
        await #expect(throws: conflict) { try await store.editTree(.delete(action.id), in: task.id) }
        #expect(TaskTreeEdit.message(for: conflict) == TaskCopy.lastAction)
        let refreshed = try #require(store.task(task.id))
        #expect(refreshed.actions.filter { !$0.done }.map(\.id) == [action.id])
        #expect(!refreshed.tree.hasPendingAction(excluding: action.id))
        #expect(store.plan?.spread?.first { $0.taskId == task.id }?.remainingActions == 1)
        #expect(store.editingTrees.isEmpty)
        let requests = await server.requests
        #expect(Array(requests.suffix(3)) == [
            "DELETE /v1/nodes/\(action.id.uuidString.lowercased())",
            "GET /v1/tasks/\(task.id.uuidString.lowercased())",
            "POST /v1/plan/today",
        ])
        await #expect(throws: conflict) { try await store.editTree(.delete(action.id), in: task.id) }
        #expect(await server.requests == requests)

        let completed = try #require(refreshed.actions.first { $0.done })
        try await store.editTree(.delete(completed.id), in: task.id)
        #expect(store.task(task.id)?.pendingAction(action.id) == action)
    }

    @Test func completedTreeOnlyAcceptsUndoOfAnActionWithoutOtherFields() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let (task, action) = try #require(store.nextAction)
        let goal = try #require(task.nodes.first { !$0.isAction })
        let save = try #require(store.complete(task.id))
        await save.value
        let done = try #require(store.task(task.id))
        try #require(done.isDone)
        let requests = await server.requests
        let blocked: [TaskTreeEdit] = [
            .add(NewTaskNode(parentId: nil, title: "提出", isAction: true)),
            .edit(goal.id, TaskNodePatch(doneCriteria: "図がそろった。")),
            .edit(goal.id, TaskNodePatch(done: false)),
            .edit(action.id, TaskNodePatch(position: 1)),
            .edit(action.id, TaskNodePatch(done: true)),
            .edit(action.id, TaskNodePatch(title: "修正", done: false)),
            .delete(action.id), .decompose,
        ]
        for edit in blocked {
            await #expect(throws: APIClient.Failure.server(status: 409, code: "task_changed")) {
                try await store.editTree(edit, in: task.id)
            }
        }
        #expect(await server.requests == requests)
        #expect(store.editingTrees.isEmpty)
        #expect(store.task(task.id) == done)

        let undo = TaskNodePatch(done: false)
        let body = try APIClient.encoder.encode(undo)
        #expect(try JSONDecoder().decode([String: Bool].self, from: body) == ["done": false])
        let write = try #require(store.toggle(action: action.id, in: task.id))
        await write.value
        #expect(store.task(task.id)?.pendingAction(action.id) == action)
        #expect(store.task(task.id)?.isDone == false)
        #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/nodes/") }.count == 1)
    }

    @Test func focusCompletionReloadsAnActionCompletedOnAnotherDevice() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let (task, action) = try #require(store.nextAction)
        store.startFocus(on: task.id, nodeID: action.id)
        _ = try await TaskProgress.task(undo: nil).save(in: task.id, api: store.api)
        let finish = try #require(store.handleFocus(.done))
        await finish.value
        await store.focusTracker.flush()?.value
        #expect(store.task(task.id)?.isDone == true)
        #expect(store.focusTracker.session?.needsActionSave == false)
        #expect(store.saveFocusedAction() == nil)
        #expect(store.watchActionTitle == store.nextAction?.action.title)
        #expect(await server.requests.contains("GET /v1/tasks/\(task.id.uuidString.lowercased())"))
        #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/nodes/") }.count == 1)
        #expect(await server.recordings.map(\.endReason) == [nil, .actionDone])
    }

    @Test func focusConflictKeepsTheSavePendingWhenOnlyTheTitleChanged() async throws {
        let server = SampleServer()
        let other = try #require(SampleData.store(server: server))
        var api = other.api
        api.transport = { request in
            if request.httpMethod == "PATCH", request.url?.path.hasPrefix("/v1/nodes/") == true {
                throw APIClient.Failure.server(status: 409, code: "task_changed")
            }
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: try LocalDatabase(path: nil), sources: other.sources)
        await store.load()
        let (task, action) = try #require(store.nextAction)
        store.startFocus(on: task.id, nodeID: action.id)
        let rename = TaskTreeEdit.edit(action.id, TaskNodePatch(title: "見出しを並べる"))
        _ = try await rename.save(in: task.id, api: other.api)

        let finish = try #require(store.handleFocus(.done))
        await finish.value
        await store.focusTracker.flush()?.value
        #expect(store.focusedAction?.title == "見出しを並べる")
        #expect(store.focusedAction?.done == false)
        #expect(store.focusTracker.session?.needsActionSave == true)
        #expect(!store.savingFocusAction)
    }

    @Test func completionFromLockScreenMustMatchTheCurrentSession() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let first = try #require(store.nextAction)
        let now = Date.now
        store.startFocus(on: first.task.id, nodeID: first.action.id, now: now)
        let original = try #require(store.focusTracker.session)
        await store.focusTracker.flush()?.value
        let opening = try #require(await server.recordings.first)
        #expect(opening.endReason == nil && opening.nodeId == first.action.id)
        #expect(store.watchActionTitle == first.action.title)
        store.restoreFocus(now: now.addingTimeInterval(1_520))
        #expect(store.focusTracker.session?.phase == .focusEnded)
        #expect(store.nextAction?.action.id == first.action.id)
        store.handleFocus(.takeBreak, at: now.addingTimeInterval(1_530))
        #expect(store.watchActionTitle == "休憩中")
        await store.completeFromLockScreen(id: original.id, at: now.addingTimeInterval(1_600))
        #expect(store.focusTracker.session?.phase == .resting)
        store.restoreFocus(now: now.addingTimeInterval(1_900))
        #expect(store.watchActionTitle == TaskCopy.breakEnded)
        store.handleFocus(.continueFocus, at: now.addingTimeInterval(1_910))
        let second = try #require(store.focusTracker.session)
        #expect(second.id != original.id)
        await store.completeFromLockScreen(id: original.id, at: now.addingTimeInterval(1_920))
        #expect(store.focusTracker.session?.phase == .working)
        #expect(store.task(first.task.id)?.doneCount == first.task.doneCount)
        await store.completeFromLockScreen(id: second.id, at: now.addingTimeInterval(1_930))
        await store.completeFromLockScreen(id: second.id, at: now.addingTimeInterval(1_940))
        #expect(store.task(first.task.id)?.doneCount == first.task.doneCount + 1)
        #expect(store.focusTracker.session?.needsActionSave == false)
        let next = try #require(store.nextAction)
        #expect(next.action.id != first.action.id)
        #expect(await server.recordings.map(\.endReason) == [nil, .timerDone, nil, .actionDone])
        #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/nodes/") }.count == 1)
        store.startFocus(on: next.task.id, nodeID: next.action.id, now: now.addingTimeInterval(1_950))
        #expect(store.focus?.nodeID == next.action.id)
        store.handleFocus(.stop, at: now.addingTimeInterval(1_960))
        await store.focusTracker.flush()?.value
        #expect(await server.recordings.last?.endReason == .stopped)
    }

    @Test func offlineOpeningPrecedesItsEndingAfterRelaunchAndOnlyBelongsToTheOwner() async throws {
        let owner = UUID()
        let key = "FocusTrackerTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: key))
        defer { defaults.removePersistentDomain(forName: key) }
        let url = try #require(URL(string: "https://sample.invalid"))
        let offline = APIClient(baseURL: url, accessToken: { "sample" }, transport: { _ in throw APIClient.Failure.offline })
        let before = FocusTracker(api: offline, owner: owner, defaults: defaults)
        let target = FocusTarget(taskID: UUID(), nodeID: UUID())
        let now = Date.now
        before.start(target, at: now)
        await before.flush()?.value
        #expect(before.deliveryFailed)
        before.detach()
        let server = SampleServer()
        let client = APIClient(baseURL: url, accessToken: { "sample" }, transport: { request in
            struct LegacySession: Decodable {
                let stepId: UUID
                let completed: Bool
            }
            guard let body = request.httpBody, let legacy = try? JSONDecoder().decode(LegacySession.self, from: body),
                  legacy.stepId == target.nodeID, !legacy.completed else {
                throw APIClient.Failure.server(status: 400, code: "invalid_input")
            }
            return try await server.respond(to: request)
        })
        let other = FocusTracker(api: client, owner: UUID(), defaults: defaults)
        #expect(other.session == nil)
        #expect(other.flush() == nil)
        let rebooted = FocusTracker(api: client, owner: owner, defaults: defaults)
        #expect(rebooted.session?.target == target)
        #expect(rebooted.apply(.tick, at: now.addingTimeInterval(1_700)))
        await rebooted.flush()?.value
        #expect(!rebooted.deliveryFailed && !rebooted.recordingLost)
        let delivered = await server.recordings
        #expect(delivered.map(\.endReason) == [nil, .timerDone])
        #expect(delivered.first?.startedAt == delivered.last?.startedAt)
        #expect(rebooted.session?.needsActionSave == false)
        #expect(rebooted.flush() == nil)
    }

    @Test func expiredSessionIsNotRetriedAsANewStart() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        let tracker = store.focusTracker
        tracker.start(FocusTarget(taskID: UUID(), nodeID: UUID()), at: Date.now.addingTimeInterval(-90_000))
        _ = tracker.apply(.tick, at: .now)
        await tracker.flush()?.value
        #expect(tracker.recordingLost)
        #expect(!tracker.deliveryFailed)
        #expect(tracker.flush() == nil)
        #expect(await server.recordings.isEmpty)
    }
}
