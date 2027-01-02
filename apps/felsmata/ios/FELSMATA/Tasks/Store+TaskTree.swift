import Foundation

struct NewTaskNode: Codable, Equatable {
    let parentId: UUID?
    let title: String
    private var isAction = true

    init(parentId: UUID?, title: String) {
        self.parentId = parentId
        self.title = title
    }
}

struct TaskNodePatch: Codable, Equatable {
    var title: String?
    var position: Int?
    var done: Bool?
    var progressPercent: Int?
    var prepRequested: Bool?
}

enum TaskTreeEdit {
    case root(TaskPatch)
    case add(NewTaskNode)
    case edit(UUID, TaskNodePatch)
    case delete(UUID)
    case decompose
    case revise(TaskBrief, assumptions: [String])
    case answer(UUID, TaskQuestion.Answer)

    func validate(in tree: TaskTree, isDone: Bool, decomposeFailed: Bool = false, questions: [TaskQuestion] = []) throws {
        if case .root(let patch) = self {
            if let title = patch.title, TaskField.title.validated(title) == nil {
                throw APIClient.Failure.server(status: 400, code: "invalid_input")
            }
            return
        }
        if case .decompose = self, !decomposeFailed {
            throw APIClient.Failure.server(status: 409, code: "task_changed")
        }
        if isDone {
            guard case let .edit(id, patch) = self, patch == TaskNodePatch(done: false),
                  tree.actions.contains(where: { $0.id == id }) else {
                throw APIClient.Failure.server(status: 409, code: "task_changed")
            }
        }
        if case .delete(let id) = self, tree.actions.contains(where: { $0.id == id }), !tree.hasPendingAction(excluding: id) {
            throw APIClient.Failure.server(status: 409, code: "last_action")
        }
        if case let .edit(id, patch) = self, let percent = patch.progressPercent {
            guard patch == TaskNodePatch(progressPercent: percent), ActionCheckpoint(rawValue: percent) != nil,
                  tree.actions.contains(where: { $0.id == id && $0.checkpoint != nil }) else {
                throw APIClient.Failure.server(status: 422, code: "invalid_node_change")
            }
        }
        if case let .edit(id, patch) = self, let requested = patch.prepRequested {
            guard patch == TaskNodePatch(prepRequested: requested),
                  let node = tree.actions.first(where: { $0.id == id }),
                  node.canReceivePreparation, node.awaitingPreparation != requested else {
                throw APIClient.Failure.server(status: 422, code: "invalid_node_change")
            }
        }
        if case let .answer(id, answer) = self {
            guard let question = questions.first(where: { $0.id == id }) else {
                throw APIClient.Failure.server(status: 409, code: "question_closed")
            }
            if case let .option(index) = answer, !question.options.indices.contains(index) {
                throw APIClient.Failure.server(status: 422, code: "invalid_option")
            }
        }
    }

    func save(in taskID: UUID, api: APIClient) async throws -> TaskDTO {
        let path = "/v1/tasks/\(taskID.uuidString)"
        switch self {
        case let .root(patch):
            return try await api.send("PATCH", path, patch)
        case let .add(node):
            return try await api.send("POST", path + "/nodes", node)
        case let .edit(nodeID, patch):
            return try await api.send("PATCH", "/v1/nodes/\(nodeID.uuidString)", patch)
        case let .delete(nodeID):
            try await api.delete("/v1/nodes/\(nodeID.uuidString)")
            return try await api.get(path)
        case .decompose:
            return try await api.send("POST", path + "/decompose", ["force": true])
        case .revise(_, let assumptions):
            return try await api.send("POST", path + "/decompose", ["assumptions": assumptions])
        case let .answer(id, answer):
            let endpoint = path + "/questions/\(id.uuidString)/answer"
            switch answer {
            case .option(let index): return try await api.send("POST", endpoint, ["option": index])
            case .dismiss: return try await api.send("POST", endpoint, ["dismiss": true])
            }
        }
    }

    static func message(for error: Error) -> String {
        switch error {
        case APIClient.Failure.server(409, "last_action"): TaskCopy.lastAction
        case APIClient.Failure.server(_, "duplicate_node"): "同じ名前があります"
        case APIClient.Failure.server(_, "tree_limit"): "これ以上は追加できません"
        case APIClient.Failure.server(400, _): "入力を確認してください"
        case APIClient.Failure.server(404, _), APIClient.Failure.server(409, _): "タスクが変わりました。もう一度確認してください"
        default: "保存を確認できませんでした。もう一度お試しください"
        }
    }
}

extension Store {
    var preparationConnections: [McpConnection] {
        let agents = agentConnections
        guard !agents.loadFailed, !agents.busy,
              AgentServer(agents.serverURL, apiBaseURL: api.baseURL) != nil else { return [] }
        return agents.connections.filter { $0.canPrepare == true }
    }

    var canQueuePreparation: Bool {
        preparationConnections.contains { $0.canQueuePreparation == true }
    }

    func updateTaskList(_ operation: @escaping @MainActor () async -> Void) async {
        let previous = taskListUpdate
        let update = Task {
            await previous?.value
            if !Task.isCancelled { await operation() }
        }
        taskListUpdate = update
        await withTaskCancellationHandler { await update.value } onCancel: { update.cancel() }
        if taskListUpdate == update { taskListUpdate = nil }
    }

    @discardableResult
    func reloadTree(_ taskID: UUID) async -> Bool {
        do {
            let latest: TaskDTO = try await api.get("/v1/tasks/\(taskID.uuidString)")
            guard latest.id == taskID, latest.fmTaskNodes != nil || latest.status == "done" else { return false }
            mergeTasks([latest])
        } catch APIClient.Failure.server(404, "task_not_found") {
            removeTask(taskID)
        } catch {
            return false
        }
        if isLoaded { await refreshPlan() }
        return true
    }

    func editTree(_ edit: TaskTreeEdit, in taskID: UUID) async throws {
        try await editTree(edit, in: taskID, stopping: nil)
    }

    func finishPartly(_ session: FocusSessionLog.Session, at now: Date, progress: ActionCheckpoint) async throws {
        guard focusTracker.session?.id == session.id, session.phase != .completed else {
            throw APIClient.Failure.server(status: 409, code: "task_changed")
        }
        let patch = TaskNodePatch(progressPercent: progress.rawValue)
        try await editTree(.edit(session.target.nodeID, patch), in: session.target.taskID, stopping: (session.id, now))
    }

    private func editTree(_ edit: TaskTreeEdit, in taskID: UUID, stopping session: (id: UUID, at: Date)?) async throws {
        guard editingTrees.insert(taskID).inserted else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
        defer { editingTrees.remove(taskID) }
        await waitForProgress(in: taskID)
        guard let current = task(taskID) else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
        if case let .revise(original, assumptions) = edit {
            guard current.brief == original else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
            guard original.canRevise(with: assumptions, retry: current.decomposeFailed) else {
                throw APIClient.Failure.server(status: 400, code: "invalid_input")
            }
        }
        try edit.validate(in: current.tree, isDone: current.isDone, decomposeFailed: current.decomposeFailed,
                          questions: current.questions)
        if case let .edit(_, patch) = edit, patch.prepRequested == true, !canQueuePreparation {
            throw APIClient.Failure.server(status: 403, code: "preparation_not_allowed")
        }
        do {
            let response = try await edit.save(in: taskID, api: api)
            if case .revise = edit, response.id != taskID || response.status != "open" {
                throw APIClient.Failure.server(status: 409, code: "task_changed")
            }
            if case let .edit(id, patch) = edit, let requested = patch.prepRequested {
                guard response.id == taskID, response.status == "open",
                      let node = response.fmTaskNodes?.first(where: { $0.id == id }),
                      node.canReceivePreparation, node.prepRequested == requested else {
                    throw APIClient.Failure.server(status: 409, code: "task_changed")
                }
            }
            if case let .edit(id, patch) = edit, let percent = patch.progressPercent, response.id == taskID,
               response.fmTaskNodes?.contains(where: { $0.id == id && $0.progressPercent == percent }) == true {
                recordCheckpoint(task: taskID, action: id, percent: percent, at: session?.at ?? sources.now())
            }
            mergeTasks([response])
            if let session, let active = focusTracker.session, active.id == session.id, active.phase != .completed {
                await leaveFocus(at: session.at)
                return
            }
            let changedStart = response.status == "open" && response.plannedAt != current.plannedAt
            await refreshAfterTaskChange(plannedStart: changedStart ? response.plannedAt : nil)
        } catch {
            await reloadTree(taskID)
            throw error
        }
    }
}
