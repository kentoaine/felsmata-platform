import Foundation

/// 追加シートの操作。類型の表が読めないときは、呼ぶ側がタイトルだけの追加に戻す。
extension Store {
    func taskKinds() async -> [TaskKindDTO]? {
        let response: TaskKindsResponse? = try? await api.get("/v1/task-kinds")
        guard let kinds = response?.kinds, !kinds.isEmpty else { return nil }
        return kinds
    }

    @discardableResult
    func addTask(_ input: NewTaskInput, onAdded: (UUID) -> Void = { _ in }) async throws -> Task<Void, Never> {
        let created: TaskDTO = try await api.send("POST", "/v1/tasks", input)
        mergeTasks([created])
        onAdded(created.id)
        return Task {
            if created.status == "open" { await refreshAfterTaskChange(plannedStart: created.plannedAt) }
        }
    }

    @discardableResult
    func complete(_ taskID: UUID, undo: Set<UUID>? = nil) -> Task<Void, Never>? {
        guard task(taskID)?.isDone == (undo != nil) else { return nil }
        return changeProgress(.task(undo: undo), in: taskID)
    }
}

enum TaskProgress {
    case action(UUID, Bool)
    case task(undo: Set<UUID>?)

    var isCompletion: Bool {
        switch self {
        case .action(_, let done): done
        case .task(let undo): undo == nil
        }
    }

    func apply(to task: inout TaskItem) {
        switch self {
        case let .action(id, done):
            task.setAction(id, done: done)
        case .task(let undo):
            task.statusIsDone = undo == nil
            task.completedAt = undo == nil ? .now : nil
            var nodes = task.nodes
            for index in nodes.indices where nodes[index].isAction {
                let node = nodes[index]
                nodes[index].doneAt = undo?.contains(node.id) == true ? nil : node.doneAt ?? .now
            }
            task.nodes = nodes
        }
    }

    func save(in taskID: UUID, api: APIClient) async throws -> TaskDTO {
        switch self {
        case let .action(id, done):
            return try await TaskTreeEdit.edit(id, TaskNodePatch(done: done)).save(in: taskID, api: api)
        case .task(let undo):
            let saved: TaskDTO = try await api.send("PATCH", "/v1/tasks/\(taskID.uuidString)",
                                                    TaskPatch(status: undo == nil ? "done" : "open"))
            guard let undo, saved.status == "open" else { return saved }
            let actions = TaskTree(saved.fmTaskNodes ?? []).actions
            guard actions.allSatisfy(\.done), let action = actions.first(where: { undo.contains($0.id) }) else { return saved }
            return try await TaskProgress.action(action.id, false).save(in: taskID, api: api)
        }
    }
}
