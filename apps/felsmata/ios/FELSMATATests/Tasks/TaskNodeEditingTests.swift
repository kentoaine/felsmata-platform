import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct TaskNodeEditingTests {
    private func action(_ title: String, parent: UUID? = nil) -> TaskTreeEdit {
        .add(NewTaskNode(parentId: parent, title: title))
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
        _ = try await action("Ａ　Ｂ", parent: parent).save(in: task.id, api: store.api)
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

    @Test func sampleAllowsNestedActionsAndCapsTheirCount() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.nextAction?.task)
        let second = try #require(task.tree.rows.first { $0.depth == 2 && !$0.node.isAction })
        let limit = APIClient.Failure.server(status: 422, code: "tree_limit")
        let nested = try await action("冒頭を書く", parent: second.id).save(in: task.id, api: store.api)
        #expect(nested.fmTaskNodes?.contains { $0.title == "冒頭を書く" && $0.parentId == second.id } == true)
        for index in (task.actions.count + 1)..<40 {
            _ = try await action("項目\(index)").save(in: task.id, api: store.api)
        }
        await #expect(throws: limit) { try await action("追加分").save(in: task.id, api: store.api) }
        let result: TaskDTO = try await store.api.get("/v1/tasks/\(task.id)")
        #expect(result.fmTaskNodes?.filter(\.isAction).count == 40)
    }
}
