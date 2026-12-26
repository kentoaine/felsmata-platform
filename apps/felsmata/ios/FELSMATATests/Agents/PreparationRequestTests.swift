import Foundation
import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct PreparationRequestTests {
    @Test func oneExplicitRequestKeepsThePlanAndCanBeCancelledAfterRevocation() async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        var api = sample.api
        api.transport = { request in
            if request.httpMethod == "PATCH" {
                let body = try #require(request.httpBody)
                let values = try JSONDecoder().decode([String: Bool].self, from: body)
                #expect(Array(values.keys) == ["prepRequested"])
            }
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        let (task, action) = try #require(store.nextAction)
        let plan = try #require(store.plan)
        let request = TaskTreeEdit.edit(action.id, .init(prepRequested: true))
        let cancel = TaskTreeEdit.edit(action.id, .init(prepRequested: false))
        let path = "PATCH /v1/nodes/\(action.id.uuidString.lowercased())"
        #expect(!store.canQueuePreparation)
        await #expect(throws: APIClient.Failure.self) { try await store.editTree(request, in: task.id) }
        await store.agentConnections.reload(offerPairingIfEmpty: false)
        let connection = try #require(store.preparationConnections.first)
        #expect(connection.canQueuePreparation == true)
        #expect(store.canQueuePreparation)
        let before = await server.requests
        #expect(!before.contains(path))

        async let first: Void? = try? store.editTree(request, in: task.id)
        async let second: Void? = try? store.editTree(request, in: task.id)
        let (one, two): (Void?, Void?) = await (first, second)
        #expect((one == nil) != (two == nil))
        let after = await server.requests
        #expect(Array(after.dropFirst(before.count)) == [path, "POST /v1/plan/today"])
        let updated = try #require(store.task(task.id))
        #expect(updated.actions.filter(\.awaitingPreparation).map(\.id) == [action.id])
        #expect(updated.pendingAction(action.id)?.preparation == nil)
        #expect(updated.progress == task.progress)
        #expect(store.plan?.blocks == plan.blocks)
        #expect(store.plan?.actionCount == plan.actionCount)
        #expect(store.editingTrees.isEmpty)
        await #expect(throws: APIClient.Failure.self) { try await store.editTree(request, in: task.id) }
        #expect(await server.requests == after)

        await store.agentConnections.revoke(connection.id)
        #expect(!store.canQueuePreparation)
        try await store.editTree(cancel, in: task.id)
        #expect(store.task(task.id)?.pendingAction(action.id)?.prepRequested == false)
        #expect(store.plan?.blocks == plan.blocks)
        await #expect(throws: APIClient.Failure.self) { try await store.editTree(cancel, in: task.id) }
        await #expect(throws: APIClient.Failure.self) { try await store.editTree(request, in: task.id) }
        #expect(await server.requests.filter { $0 == path }.count == 2)
    }

    @Test(arguments: [false, true])
    func separatePermissionsAndWrongOriginsCannotEnableRequests(wrongOrigin: Bool) async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        let host = wrongOrigin ? "other.invalid" : "sample.invalid"
        let flag = wrongOrigin ? #","can_queue_preparation":true"# : ""
        let reply = Data("""
        {"server_url":"https://\(host)/mcp","connections":[
         {"id":"\(UUID())","client_name":"A","redirect_host":"a.invalid","created_at":"2026-12-01T00:00:00Z","can_prepare":true\(flag)},
         {"id":"\(UUID())","client_name":"B","redirect_host":"b.invalid","created_at":"2026-12-01T00:00:00Z","can_prepare":false,"can_queue_preparation":true},
         {"id":"\(UUID())","client_name":"C","redirect_host":"c.invalid","created_at":"2026-12-01T00:00:00Z","can_prepare":true,"can_queue_preparation":false}
        ]}
        """.utf8)
        var api = sample.api
        api.transport = { request in
            let (data, response) = try await server.respond(to: request)
            return (request.url?.path == "/v1/mcp/connections" ? reply : data, response)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        await store.agentConnections.reload(offerPairingIfEmpty: false)
        #expect(!store.agentConnections.loadFailed)
        #expect(store.agentConnections.connections.count == 3)
        #expect(store.preparationConnections.map(\.clientName) == (wrongOrigin ? [] : ["A", "C"]))
        #expect(!store.canQueuePreparation)
        let (task, action) = try #require(store.nextAction)
        let before = await server.requests
        await #expect(throws: APIClient.Failure.self) {
            try await store.editTree(.edit(action.id, .init(prepRequested: true)), in: task.id)
        }
        #expect(await server.requests == before)
    }

    @Test func aFailedConnectionRefreshCannotAuthorizeUsingThePreviousResult() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        await store.agentConnections.reload(offerPairingIfEmpty: false)
        #expect(store.canQueuePreparation)
        await server.disconnect()
        await store.agentConnections.reload(offerPairingIfEmpty: false)
        #expect(store.agentConnections.loadFailed)
        #expect(!store.canQueuePreparation)
        #expect(store.preparationConnections.isEmpty)
        let (task, action) = try #require(store.nextAction)
        let before = await server.requests
        await #expect(throws: APIClient.Failure.self) {
            try await store.editTree(.edit(action.id, .init(prepRequested: true)), in: task.id)
        }
        #expect(await server.requests == before)
    }

    @Test(arguments: [false, true], [false, true])
    func aLostResponseReloadsTheActualRequestWithoutSendingItAgain(requested: Bool, saved: Bool) async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        var api = sample.api
        api.transport = { request in
            if request.httpMethod == "PATCH", let body = request.httpBody,
               try JSONDecoder().decode([String: Bool].self, from: body) == ["prepRequested": requested] {
                if saved { _ = try await server.respond(to: request) }
                throw APIClient.Failure.offline
            }
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        await store.agentConnections.reload(offerPairingIfEmpty: false)
        let (task, action) = try #require(store.nextAction)
        if !requested { try await store.editTree(.edit(action.id, .init(prepRequested: true)), in: task.id) }
        let before = await server.requests
        await #expect(throws: APIClient.Failure.offline) {
            try await store.editTree(.edit(action.id, .init(prepRequested: requested)), in: task.id)
        }
        let updated = try #require(store.task(task.id)?.pendingAction(action.id))
        #expect(updated.awaitingPreparation == (saved ? requested : !requested))
        #expect(store.editingTrees.isEmpty)
        let requests = await server.requests.dropFirst(before.count)
        #expect(requests.filter { $0.hasPrefix("PATCH ") }.count == (saved ? 1 : 0))
        #expect(requests.contains("GET /v1/tasks/\(task.id.uuidString.lowercased())"))
    }

    @Test func successWithoutTheRequestedFlagIsNotConfirmation() async throws {
        let sample = try #require(SampleData.store())
        let list: TasksResponse = try await sample.api.get("/v1/tasks")
        let task = try #require(list.tasks.first)
        let action = try #require(task.fmTaskNodes?.first { $0.canReceivePreparation })
        let unchanged = try APIClient.encoder.encode(task)
        var api = sample.api
        let transport = api.transport
        api.transport = { request in
            guard request.httpMethod == "PATCH", let url = request.url else { return try await transport(request) }
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (unchanged, response)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        store.mergeTasks([task])
        await store.agentConnections.reload(offerPairingIfEmpty: false)
        await #expect(throws: APIClient.Failure.server(status: 409, code: "task_changed")) {
            try await store.editTree(.edit(action.id, .init(prepRequested: true)), in: task.id)
        }
        #expect(store.task(task.id)?.pendingAction(action.id)?.awaitingPreparation == false)
        #expect(store.editingTrees.isEmpty)
    }

    @Test func onlyPreparationRequestsAskForPendingActionsAcrossDatesAndCheckTheLatestVersion() throws {
        for text in [AgentRequest.preparation.prompt, AgentPrompts.schedule] {
            for phrase in ["list_tasks(requested_only:true)", "期限", "未着", "対応していなければ", "全件",
                           "再取得したノードも prep_requested:true", "list_tasks(action_id:", "task_id", "action_id", "updated_at",
                           "expected_updated_at", "attach_preparation", "stale", "再試行せず", "saved"] {
                #expect(text.contains(phrase))
            }
        }
        let node = TaskNode(id: UUID(), title: "外に出さない題名", doneCriteria: "外に出さない条件",
                            isAction: true, position: 0, prepRequested: true)
        let direct = try #require(AgentRequest.preparation(for: node))
        #expect(direct.contains(node.id.uuidString))
        #expect(!direct.contains("外に出さない"))
        #expect(direct.contains("expected_updated_at"))
        #expect(!direct.contains("get_schedule"))
        for text in [direct, AgentRequest.context.prompt, AgentPrompts.shareContext] {
            #expect(!text.contains("requested_only"))
            #expect(!text.contains("毎朝"))
        }
    }

    @Test func onlyOneUnfinishedActionWithoutMaterialsCanChangeItsRequest() throws {
        var action = TaskNode(id: UUID(), title: "見出し", isAction: true, position: 0)
        let request = TaskTreeEdit.edit(action.id, .init(prepRequested: true))
        let cancel = TaskTreeEdit.edit(action.id, .init(prepRequested: false))
        let tree = TaskTree([action])
        try request.validate(in: tree, isDone: false)
        #expect(throws: APIClient.Failure.self) { try request.validate(in: tree, isDone: true) }
        #expect(throws: APIClient.Failure.self) { try cancel.validate(in: tree, isDone: false) }
        let mixed: [TaskNodePatch] = [
            .init(title: "別の見出し", prepRequested: true), .init(position: 1, prepRequested: true),
            .init(done: false, prepRequested: true), .init(progressPercent: 25, prepRequested: true)
        ]
        for patch in mixed {
            #expect(throws: APIClient.Failure.self) {
                try TaskTreeEdit.edit(action.id, patch).validate(in: tree, isDone: false)
            }
        }
        action.prepRequested = true
        #expect(action.awaitingPreparation)
        try cancel.validate(in: TaskTree([action]), isDone: false)
        #expect(throws: APIClient.Failure.self) { try request.validate(in: TaskTree([action]), isDone: false) }
        var completed = action, archived = action, heading = action, delivered = action
        completed.doneAt = .now
        archived.archivedAt = .now
        heading.isAction = false
        delivered.preparation = Preparation(summary: "資料")
        for var node in [completed, archived, heading, delivered] {
            #expect(!node.awaitingPreparation)
            #expect(AgentRequest.preparation(for: node) == nil)
            #expect(throws: APIClient.Failure.self) { try cancel.validate(in: TaskTree([node]), isDone: false) }
            node.prepRequested = false
            #expect(throws: APIClient.Failure.self) { try request.validate(in: TaskTree([node]), isDone: false) }
        }
    }
}

@MainActor
extension PreparationRequestTests {
    @Test(arguments: [false, true])
    func voiceOverDistinguishesAnOutstandingRequestFromDeliveredMaterials(delivered: Bool) throws {
        let materials = Preparation(summary: "資料")
        let node = TaskNode(id: UUID(), title: "見出し", isAction: true, position: 0,
                            preparation: delivered ? materials : nil, prepRequested: true)
        let view = VStack { PreparationLink(node: node, general: materials) }
            .dynamicTypeSize(.accessibility3).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 600)
        defer { window.isHidden = true }
        let labels = accessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(labels.contains { $0.contains("資料はまだ届いていません") } == !delivered)
        #expect(labels.contains("タスク全体の資料を見る") == !delivered)
        #expect(labels.contains("下準備を見る") == delivered)
    }
}
