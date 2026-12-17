import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct TaskNodeEditingTests {
    private func goal(_ title: String, parent: UUID? = nil) -> TaskTreeEdit {
        .add(NewTaskNode(parentId: parent, title: title, isAction: false, doneCriteria: "内容を確認した。"))
    }

    private func action(_ title: String, parent: UUID? = nil) -> TaskTreeEdit {
        .add(NewTaskNode(parentId: parent, title: title, isAction: true))
    }

    @Test func retryAfterTheFirstActionFailsOnlyAddsTheActionToTheSavedGoal() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let task = try #require(store.nextAction?.task)
        var draft = TaskNodeDraft.new(parent: nil, isAction: false)
        draft.title = "図表"
        draft.criteria = "図に説明がある。"
        draft.firstAction = "  凡例を書く  "
        for index in task.nodes.count..<59 {
            _ = try await goal("章\(index)").save(in: task.id, api: store.api)
        }

        let before = await server.requests.count
        await #expect(throws: APIClient.Failure.server(status: 422, code: "tree_limit")) {
            try await draft.save(in: task.id, store: store)
        }
        let full = try #require(store.task(task.id))
        #expect(full.nodes.count == 60)
        let saved = try #require(full.tree.unfinishedGoals.first { $0.title == "図表" })
        #expect(draft.mode == .add(parent: saved.id))
        #expect(draft.isAction && !draft.needsFirstAction)
        #expect(draft.title.trimmingCharacters(in: .whitespacesAndNewlines) == "凡例を書く")
        #expect(store.editingTrees.isEmpty)

        let spare = try #require(full.tree.unfinishedGoals.first { $0.id != saved.id })
        try await store.editTree(.delete(spare.id), in: task.id)
        let parent = try await draft.save(in: task.id, store: store)
        #expect(parent == saved.id)
        let updated = try #require(store.task(task.id))
        #expect(updated.nodes.filter { $0.title == "図表" }.map(\.id) == [saved.id])
        #expect(updated.actions.filter { $0.parentId == saved.id }.map(\.title) == ["凡例を書く"])
        #expect(!updated.tree.unfinishedGoals.contains { $0.id == saved.id })
        let writes = await server.requests.dropFirst(before).filter { $0.hasSuffix("/nodes") && $0.hasPrefix("POST ") }
        #expect(writes.count == 3)
    }

    @Test func sampleRejectsInvalidParentsNonLeafDeletionAndDeletingTheLastAction() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let (task, leaf) = try #require(store.nextAction)
        let parent = try #require(leaf.parentId)
        let cases: [(TaskTreeEdit, Int, String)] = [
            (action("確認", parent: UUID()), 404, "node_not_found"),
            (action("確認", parent: leaf.id), 422, "invalid_parent"),
            (.delete(parent), 409, "node_has_children"),
            (.edit(parent, TaskNodePatch(done: true)), 422, "invalid_node_change"),
            (.edit(leaf.id, TaskNodePatch(doneCriteria: "確認済み。")), 422, "invalid_node_change"),
        ]
        for (edit, status, code) in cases {
            await #expect(throws: APIClient.Failure.server(status: status, code: code)) {
                try await edit.save(in: task.id, api: store.api)
            }
        }
        let single = try #require(store.openTasks.first { $0.actions.count == 1 })
        let last = try #require(single.actions.first)
        await #expect(throws: APIClient.Failure.server(status: 409, code: "last_action")) {
            try await TaskTreeEdit.delete(last.id).save(in: single.id, api: store.api)
        }
        let unchanged: TaskDTO = try await store.api.get("/v1/tasks/\(task.id)")
        #expect(unchanged.fmTaskNodes?.map(\.id) == task.nodes.map(\.id))
    }

    @Test func duplicateNamesUseNormalizedSiblingsForCreationAndRename() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let (task, leaf) = try #require(store.nextAction)
        let parent = try #require(leaf.parentId)
        _ = try await goal("Ａ　Ｂ", parent: parent).save(in: task.id, api: store.api)
        let duplicate = APIClient.Failure.server(status: 409, code: "duplicate_node")
        await #expect(throws: duplicate) {
            try await action("a  b", parent: parent).save(in: task.id, api: store.api)
        }
        await #expect(throws: duplicate) {
            try await TaskTreeEdit.edit(leaf.id, TaskNodePatch(title: "A b")).save(in: task.id, api: store.api)
        }
        _ = try await TaskTreeEdit.edit(leaf.id, TaskNodePatch(title: leaf.title)).save(in: task.id, api: store.api)
        _ = try await action("a b").save(in: task.id, api: store.api)
    }

    @Test func sampleReservesTheLastLevelForActionsAndCapsTheirCount() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.nextAction?.task)
        let second = try #require(task.tree.rows.first { $0.depth == 2 && !$0.node.isAction })
        let added = try await goal("節", parent: second.id).save(in: task.id, api: store.api)
        let third = try #require(added.fmTaskNodes?.first { $0.title == "節" })
        let limit = APIClient.Failure.server(status: 422, code: "tree_limit")
        await #expect(throws: limit) {
            try await goal("項", parent: third.id).save(in: task.id, api: store.api)
        }
        _ = try await action("冒頭を書く", parent: third.id).save(in: task.id, api: store.api)
        for index in (task.actions.count + 1)..<40 {
            _ = try await action("項目\(index)").save(in: task.id, api: store.api)
        }
        await #expect(throws: limit) { try await action("追加分").save(in: task.id, api: store.api) }
        let result = try await goal("末尾").save(in: task.id, api: store.api)
        #expect(result.fmTaskNodes?.filter(\.isAction).count == 40)
    }
}
