import Foundation

struct NewTaskNode: Codable, Equatable {
    let parentId: UUID?
    let title: String
    let isAction: Bool
    var doneCriteria: String?
}

struct TaskNodePatch: Codable, Equatable {
    var title: String?
    var doneCriteria: String?
    var position: Int?
    var done: Bool?
}

enum TaskTreeEdit {
    case root(title: String, goal: String)
    case add(NewTaskNode)
    case edit(UUID, TaskNodePatch)
    case delete(UUID)
    case decompose

    func save(in taskID: UUID, api: APIClient) async throws -> TaskDTO {
        let path = "/v1/tasks/\(taskID.uuidString)"
        switch self {
        case let .root(title, goal):
            return try await api.send("PATCH", path, TaskPatch(title: title, goal: goal))
        case let .add(node):
            return try await api.send("POST", path + "/nodes", node)
        case let .edit(nodeID, patch):
            return try await api.send("PATCH", "/v1/nodes/\(nodeID.uuidString)", patch)
        case let .delete(nodeID):
            try await api.delete("/v1/nodes/\(nodeID.uuidString)")
            return try await api.get(path)
        case .decompose:
            return try await api.send("POST", path + "/decompose", ["force": true])
        }
    }

    static func message(for error: Error) -> String {
        switch error {
        case APIClient.Failure.server(_, "duplicate_node"): "同じ名前があります"
        case APIClient.Failure.server(_, "tree_limit"): "これ以上は追加できません"
        case APIClient.Failure.server(400, _): "題名と完了の基準を確認してください"
        case APIClient.Failure.server(404, _), APIClient.Failure.server(409, _): "タスクが変わりました。もう一度確認してください"
        default: "保存を確認できませんでした。もう一度お試しください"
        }
    }
}

extension Store {
    @discardableResult
    func editTree(_ edit: TaskTreeEdit, in taskID: UUID) async throws -> TaskDTO {
        guard editingTrees.insert(taskID).inserted else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
        defer { editingTrees.remove(taskID) }
        await waitForProgress(in: taskID)
        do {
            let response = try await edit.save(in: taskID, api: api)
            mergeTasks([response])
            await refreshPlan()
            return response
        } catch {
            if let latest: TaskDTO = try? await api.get("/v1/tasks/\(taskID.uuidString)") {
                mergeTasks([latest])
                await refreshPlan()
            }
            throw error
        }
    }
}
