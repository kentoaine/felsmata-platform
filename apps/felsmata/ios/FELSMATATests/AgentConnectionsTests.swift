import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct AgentConnectionsTests {
    @Test func statusUsesScheduleReadsAndChangesAtExactlyOneDay() {
        let created = Date(timeIntervalSince1970: 1_800_000_000)
        let day: TimeInterval = 86_400
        var connection = McpConnection(id: UUID(), clientName: "AI", redirectHost: "agent.example", createdAt: created,
                                       lastUsedAt: created.addingTimeInterval(day), lastScheduleReadAt: nil)
        #expect(connection.scheduleStatus(at: created) == .waiting)
        #expect(connection.scheduleStatus(at: created.addingTimeInterval(day - 1)) == .waiting)
        #expect(connection.scheduleStatus(at: created.addingTimeInterval(day)) == .possiblyStopped)
        #expect(connection.scheduleStatus(at: created.addingTimeInterval(day + 1)) == .possiblyStopped)
        let read = created.addingTimeInterval(2 * day)
        connection.lastScheduleReadAt = read
        connection.lastUsedAt = read.addingTimeInterval(day)
        #expect(connection.scheduleStatus(at: read) == .active)
        #expect(connection.scheduleStatus(at: read.addingTimeInterval(day - 1)) == .active)
        #expect(connection.scheduleStatus(at: read.addingTimeInterval(day)) == .possiblyStopped)
        #expect(connection.scheduleStatus(at: read.addingTimeInterval(day + 1)) == .possiblyStopped)
    }

    @Test func sampleConnectionsRequireAnExplicitRequestAndReuseAnUnexpiredCode() async throws {
        let now = Date.now
        let server = SampleServer(now: now)
        let store = try #require(SampleData.store(server: server))
        let agents = store.agentConnections
        #expect(AgentPrompts.connect(agents.serverURL) == nil)
        await agents.startPairing()
        #expect(await server.requests.isEmpty)
        await agents.reload()
        #expect(AgentPrompts.connect(agents.serverURL) != nil)
        #expect(agents.connections.map(\.redirectHost) == ["research.example", "work.example", "reading.example"])
        #expect(agents.connections.map(\.canPrepare) == [true, false, nil])
        #expect(agents.connections.map { $0.scheduleStatus(at: now) } == [.waiting, .active, .possiblyStopped])
        #expect(agents.updateDates(from: now) == [now] + agents.connections.prefix(2).map(\.statusDeadline).sorted())
        #expect(await server.requests == ["GET /v1/mcp/connections"])
        async let first: Void = agents.startPairing()
        async let second: Void = agents.startPairing()
        _ = await (first, second)
        guard case .available(let offer) = agents.pairing else {
            Issue.record("新しい接続の確認コードがない")
            return
        }
        await store.agentConnections.reload()
        await agents.startPairing()
        #expect(agents.pairing == .available(offer))
        #expect(await server.requests.filter { $0 == "POST /v1/mcp/pairing" }.count == 1)
        let connection = try #require(agents.connections.first)
        await agents.revoke(connection.id)
        await agents.reload()
        #expect(agents.connections.count == 2)
        #expect(!agents.connections.contains { $0.id == connection.id })
        #expect(agents.pairing == .available(offer))
    }

    @Test func noConnectionIssuesOnceAndExpiryWaitsForAnExplicitRetry() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        let response: McpConnectionsResponse = try await store.api.get("/v1/mcp/connections")
        for connection in response.connections {
            try await store.api.delete("/v1/mcp/connections/\(connection.id.uuidString)")
        }
        let agents = store.agentConnections
        await agents.reload(offerPairingIfEmpty: false)
        #expect(agents.pairing == .idle)
        #expect(await !server.requests.contains("POST /v1/mcp/pairing"))
        await agents.reload()
        #expect(agents.connections.isEmpty)
        guard case .available(let offer) = agents.pairing else {
            Issue.record("初回の確認コードがない")
            return
        }
        await agents.reload()
        let before = offer.expiresAt.addingTimeInterval(-1)
        #expect(agents.updateDates(from: before) == [before, offer.expiresAt])
        agents.expirePairing(at: before)
        #expect(agents.pairing == .available(offer))
        agents.expirePairing(at: offer.expiresAt)
        #expect(agents.pairing == .expired)
        #expect(agents.updateDates(from: offer.expiresAt) == [offer.expiresAt])
        await agents.reload()
        #expect(agents.pairing == .expired)
        #expect(await server.requests.filter { $0 == "POST /v1/mcp/pairing" }.count == 1)
        await agents.startPairing()
        #expect(await server.requests.filter { $0 == "POST /v1/mcp/pairing" }.count == 2)
        guard case .available = agents.pairing else {
            Issue.record("押し直した後に確認コードがない")
            return
        }
    }

    @Test func aNewConnectionRetiresTheOneTimeCode() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        var api = store.api
        api.transport = { request in
            let source = request.httpMethod == "GET" ? SampleServer() : server
            return try await source.respond(to: request)
        }
        let agents = AgentConnections(api: api)
        await agents.reload()
        let original = Set(agents.connections.map(\.id))
        await agents.startPairing()
        guard case .available = agents.pairing else {
            Issue.record("確認コードが発行されていない")
            return
        }
        await agents.reload()
        #expect(agents.connections.contains { !original.contains($0.id) })
        #expect(agents.pairing == .idle)
        #expect(await server.requests == ["POST /v1/mcp/pairing"])
    }

    @Test func anUntrustedOriginCannotIssueAPairingCodeEvenWithNoConnections() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        var api = store.api
        let reply = try APIClient.encoder.encode(McpConnectionsResponse(serverUrl: "https://other.invalid/mcp", connections: []))
        api.transport = { request in
            let (data, response) = try await server.respond(to: request)
            return (request.url?.path == "/v1/mcp/connections" ? reply : data, response)
        }
        let agents = AgentConnections(api: api)
        await agents.reload()
        await agents.startPairing()
        #expect(agents.server == nil)
        #expect(agents.pairing == .idle)
        #expect(await server.requests == ["GET /v1/mcp/connections"])
    }

    @Test func failedLoadDoesNotIssueACodeAndFailedRevocationKeepsTheConnection() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        let agents = store.agentConnections
        await agents.reload()
        let connection = try #require(agents.connections.first)
        await server.disconnect()
        await agents.revoke(connection.id)
        #expect(agents.revokeFailed)
        #expect(agents.connections.contains { $0.id == connection.id })
        let next = AgentConnections(api: store.api)
        await next.reload()
        #expect(next.loadFailed)
        #expect(AgentPrompts.connect(next.serverURL) == nil)
        #expect(await !server.requests.contains("POST /v1/mcp/pairing"))
    }
}
