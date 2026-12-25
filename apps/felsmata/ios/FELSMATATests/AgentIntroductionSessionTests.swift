import Foundation
import Testing
@testable import FELSMATA

private actor IntroductionEndpoint {
    enum Reply {
        case waiting, opened, ready, second, declinedTask, savedMemory, done, lost, closed, wrongID, expired
        case failure(Int)
    }

    struct Decision: Decodable, Equatable {
        let topic: String
        let accept: Bool
    }

    let connectionID = UUID()
    let sessionID = UUID()
    private let fallback: APIClient.Transport
    private var replies: [Reply]
    private var revoked = false
    private var serverProfile: ProfileDTO?
    private var onRequest: (String, @MainActor @Sendable () async -> Void)?
    private(set) var methods: [String] = []
    private(set) var decisions: [Decision] = []
    private(set) var otherPaths: [String] = []

    init(_ replies: [Reply], fallback: @escaping APIClient.Transport) {
        self.replies = replies
        self.fallback = fallback
    }

    func setProfile(_ profile: ProfileDTO) { serverProfile = profile }

    func during(_ path: String, _ action: @escaping @MainActor @Sendable () async -> Void) {
        onRequest = (path, action)
    }

    func respond(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = try #require(request.url)
        let method = try #require(request.httpMethod)
        if let (path, action) = onRequest, url.path.hasPrefix(path) {
            onRequest = nil
            await action()
        }
        func response(_ text: String, status: Int = 200) throws -> (Data, HTTPURLResponse) {
            let http = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
            return (Data(text.utf8), http)
        }
        if url.path == "/v1/mcp/connections" {
            let items = revoked ? "" : """
            {"id":"\(connectionID)","client_name":"A","redirect_host":"a.invalid","created_at":"2026-01-01T00:00:00Z",
             "can_prepare":true,"can_introduce":true},
            {"id":"\(UUID())","client_name":"B","redirect_host":"b.invalid","created_at":"2026-01-01T00:00:00Z",
             "can_prepare":true},
            {"id":"\(UUID())","client_name":"C","redirect_host":"c.invalid","created_at":"2026-01-01T00:00:00Z",
             "can_prepare":false,"can_introduce":true}
            """
            return try response("""
            {"server_url":"https://sample.invalid/mcp","connections":[\(items)]}
            """)
        }
        if url.path.hasPrefix("/v1/mcp/connections/"), method == "DELETE" {
            revoked = true
            return try response("", status: 204)
        }
        guard url.path.hasPrefix("/v1/mcp/introductions") else {
            otherPaths.append("\(method) \(url.path)")
            if url.path == "/v1/me", let serverProfile {
                let data = try APIClient.encoder.encode(MeResponse(profile: serverProfile, categories: []))
                return try response(String(decoding: data, as: UTF8.self))
            }
            return try await fallback(request)
        }
        methods.append(method)
        if method == "POST" {
            #expect(url.path == "/v1/mcp/introductions")
            let body = try JSONDecoder().decode([String: UUID].self, from: #require(request.httpBody))
            #expect(body == ["connectionId": connectionID])
        } else {
            #expect(UUID(uuidString: url.lastPathComponent) == sessionID)
            #expect(url.deletingLastPathComponent().path == "/v1/mcp/introductions")
            if method == "PATCH" {
                let body = try #require(request.httpBody)
                let values = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
                #expect(Set(values.keys) == ["topic", "accept"])
                decisions.append(try JSONDecoder().decode(Decision.self, from: body))
            } else {
                #expect(request.httpBody == nil)
            }
        }
        guard !replies.isEmpty else {
            Issue.record("確認に余分な通信がありました")
            throw APIClient.Failure.offline
        }
        let reply = replies.removeFirst()
        let phase: String
        var id = sessionID
        var expires = Date.now.addingTimeInterval(900)
        var first = "pending"
        var second = "pending"
        switch reply {
        case .waiting: phase = "waiting"
        case .opened: phase = "opened"
        case .ready: phase = "ready"
        case .second:
            phase = "ready"
            first = "accepted"
        case .declinedTask:
            phase = "ready"
            first = "declined"
        case .savedMemory:
            phase = "done"
            first = "declined"
            second = "accepted"
        case .done:
            phase = "done"
            first = "accepted"
            second = "declined"
        case .wrongID:
            phase = "ready"
            id = UUID()
        case .expired:
            phase = "ready"
            expires = Date.now.addingTimeInterval(-1)
        case .lost: throw APIClient.Failure.offline
        case .failure(let status): return try response("{}", status: status)
        case .closed: return try response("", status: 204)
        }
        let items = phase == "waiting" || phase == "opened" ? "" : """
        {"topic":"report","text":"レポートを書く","kind":"task","basis":"user_said","due_on":"2028-02-29","answer":"\(first)"},
        {"topic":"outline_first","text":"見出しを決める","kind":"memory","basis":"inferred","due_on":null,"answer":"\(second)"}
        """
        return try response("""
        {"id":"\(id)","phase":"\(phase)","expires_at":"\(Timestamp.format(expires))","speech_enabled":false,"items":[\(items)]}
        """)
    }
}

@MainActor
private struct IntroductionFixture {
    let store: Store
    let endpoint: IntroductionEndpoint
    let session: AgentIntroductionSession

    init(_ replies: [IntroductionEndpoint.Reply], consent: Bool = true) throws {
        let sample = try #require(SampleData.store())
        var api = sample.api
        let endpoint = IntroductionEndpoint(replies, fallback: api.transport)
        api.transport = { try await endpoint.respond($0) }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 450, metricSources: MetricSources(),
                                   aiConsentVersion: consent ? AIConsent.currentVersion : nil,
                                   aiConsentAt: consent ? Timestamp.format(.now) : nil)
        self.store = store
        self.endpoint = endpoint
        self.session = AgentIntroductionSession(store: store)
    }

    var exchange: AgentIntroduction? {
        if case .conversation(_, let current) = session.screen { return current }
        return nil
    }

    func start() async {
        await session.resume()
        await session.start(endpoint.connectionID)
    }
}

@MainActor
struct AgentIntroductionSessionTests {
    @Test func losingTheLastReplyAndClosingTheSheetRecoversWithOneRead() async throws {
        let name = "reopen.introduction.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let fixture = try IntroductionFixture([.second, .lost, .done, .waiting])
        let original = AgentIntroductionSession(store: fixture.store, defaults: defaults)
        await original.resume()
        await original.start(fixture.endpoint.connectionID)
        guard case .conversation(_, let exchange) = original.screen else { Issue.record("候補なし"); return }
        let current = try #require(exchange.current)
        await original.answer(current, accept: false)
        original.pause()
        let reopened = AgentIntroductionSession(store: fixture.store, defaults: defaults)
        await reopened.resume()
        await reopened.start(fixture.endpoint.connectionID)
        guard case .conversation(_, let done) = reopened.screen else { Issue.record("再開失敗"); return }
        #expect(done.phase == .done)
        #expect(await fixture.endpoint.methods == ["POST", "PATCH", "GET"])
        #expect(await fixture.endpoint.decisions.count == 1)
        #expect(defaults.persistentDomain(forName: name)?.isEmpty != false)
        await reopened.chooseAgain()
        await reopened.start(fixture.endpoint.connectionID)
        #expect(await fixture.endpoint.methods.last == "POST")
    }

    @Test func onlyTheSignedInOwnersApprovedConnectionCanReceiveTheQuestion() async throws {
        let fixture = try IntroductionFixture([.waiting], consent: false)
        let session = fixture.session
        await fixture.start()
        #expect(session.choices.isEmpty)
        fixture.store.profile?.aiConsentVersion = AIConsent.currentVersion
        await session.resume()
        #expect(session.choices.isEmpty)
        fixture.store.profile?.aiConsentAt = Timestamp.format(.now)
        await session.resume()
        #expect(session.choices.map(\.clientName) == ["A"])
        for invalid in fixture.store.agentConnections.connections.dropFirst() {
            await session.start(invalid.id)
        }
        #expect(await fixture.endpoint.methods.isEmpty)
        async let one: Void = session.start(fixture.endpoint.connectionID)
        async let two: Void = session.start(fixture.endpoint.connectionID)
        _ = await (one, two)
        #expect(await fixture.endpoint.methods == ["POST"])
        #expect(fixture.exchange?.phase == .waiting)
        #expect(await fixture.endpoint.otherPaths.isEmpty)
    }

    @Test func onlyOneConfirmedDecisionAdvancesThePromptAndReloadsTasks() async throws {
        let fixture = try IntroductionFixture([.waiting, .opened, .ready, .second, .done])
        let session = fixture.session
        await fixture.start()
        await session.check()
        #expect(fixture.exchange?.phase == .opened)
        await session.check()
        let item = try #require(fixture.exchange?.current)
        let future = try #require(fixture.exchange?.items.last)
        await session.answer(future, accept: true)
        #expect(await fixture.endpoint.decisions.isEmpty)
        async let one: Void = session.answer(item, accept: true)
        async let two: Void = session.answer(item, accept: true)
        _ = await (one, two)
        await session.answer(item, accept: false)
        #expect(fixture.exchange?.current == future)
        #expect(await fixture.endpoint.decisions == [.init(topic: "report", accept: true)])
        #expect(await fixture.endpoint.otherPaths.contains("GET /v1/tasks"))
        let afterTask = await fixture.endpoint.otherPaths
        await session.answer(future, accept: false)
        #expect(fixture.exchange?.phase == .done)
        #expect(fixture.exchange?.current == nil)
        #expect(await fixture.endpoint.otherPaths == afterTask)
        #expect(await fixture.endpoint.methods == ["POST", "GET", "GET", "PATCH", "PATCH"])
        #expect(await fixture.endpoint.decisions.last == .init(topic: "outline_first", accept: false))
    }

    @Test func aLostAnswerIsReadBackAndNeverAutomaticallyResent() async throws {
        let fixture = try IntroductionFixture([.ready, .lost, .second, .closed])
        await fixture.start()
        let item = try #require(fixture.exchange?.current)
        await fixture.session.answer(item, accept: true)
        #expect(fixture.exchange == nil)
        await fixture.session.answer(item, accept: true)
        await fixture.session.check()
        #expect(fixture.exchange?.current?.topic == "outline_first")
        await fixture.session.end()
        #expect(fixture.session.screen == .ended)
        #expect(await fixture.endpoint.methods == ["POST", "PATCH", "GET", "DELETE"])
    }

    @Test func anApprovedMemoryRefreshesContextAndDoesNotCreateOrDecomposeATask() async throws {
        let fixture = try IntroductionFixture([.ready, .declinedTask, .savedMemory])
        await fixture.start()
        let task = try #require(fixture.exchange?.current)
        await fixture.session.answer(task, accept: false)
        #expect(await fixture.endpoint.otherPaths.isEmpty)
        let memory = try #require(fixture.exchange?.current)
        #expect(memory.kind == .memory)
        await fixture.session.answer(memory, accept: true)
        #expect(fixture.exchange?.items.map(\.answer) == [.declined, .accepted])
        #expect(await fixture.endpoint.otherPaths == ["GET /v1/context", "POST /v1/plan/today"])
    }

    @Test func conflictingAndUnconfirmedAnswersRequireAReadBeforeTheNextDecision() async throws {
        for result in [IntroductionEndpoint.Reply.failure(409), .ready, .declinedTask] {
            let fixture = try IntroductionFixture([.ready, result, .declinedTask])
            await fixture.start()
            let first = try #require(fixture.exchange?.current)
            await fixture.session.answer(first, accept: true)
            #expect(fixture.exchange == nil)
            await fixture.session.check()
            #expect(fixture.exchange?.current?.kind == .memory)
            #expect(await fixture.endpoint.methods == ["POST", "PATCH", "GET"])
            #expect(await fixture.endpoint.otherPaths.isEmpty)
        }
    }

    @Test func reconnectingAfterALostStartRequiresAnExplicitChoice() async throws {
        let fixture = try IntroductionFixture([.lost, .opened])
        await fixture.start()
        #expect(fixture.exchange == nil)
        await fixture.session.chooseAgain()
        #expect(await fixture.endpoint.methods == ["POST"])
        await fixture.session.start(fixture.endpoint.connectionID)
        #expect(fixture.exchange?.phase == .opened)
        #expect(await fixture.endpoint.methods == ["POST", "POST"])
    }

    @Test func leavingAndReturningChecksTheSameConversationWithoutStartingANewOne() async throws {
        let fixture = try IntroductionFixture([.waiting, .ready])
        await fixture.start()
        fixture.session.pause()
        await fixture.session.check()
        #expect(fixture.exchange == nil)
        #expect(await fixture.endpoint.methods == ["POST"])
        await fixture.session.resume()
        #expect(fixture.exchange?.phase == .ready)
        #expect(await fixture.endpoint.methods == ["POST", "GET"])
    }

    @Test func aLateReplyCannotReopenAPausedConversation() async throws {
        let fixture = try IntroductionFixture([.waiting, .ready, .opened])
        await fixture.start()
        await fixture.endpoint.during("/v1/mcp/introductions/") { fixture.session.pause() }
        await fixture.session.check()
        #expect(fixture.exchange == nil)
        await fixture.session.resume()
        #expect(fixture.exchange?.phase == .opened)
        #expect(await fixture.endpoint.methods == ["POST", "GET", "GET"])
    }

    @Test func revokingDuringTheTaskRefreshCannotRevealTheNextCandidate() async throws {
        let fixture = try IntroductionFixture([.ready, .second])
        await fixture.start()
        let first = try #require(fixture.exchange?.current)
        await fixture.endpoint.during("/v1/tasks") {
            await fixture.store.agentConnections.revoke(fixture.endpoint.connectionID)
        }
        await fixture.session.answer(first, accept: true)
        #expect(fixture.exchange == nil)
        #expect(fixture.session.choices.isEmpty)
        #expect(await fixture.endpoint.methods == ["POST", "PATCH"])
    }

    @Test func aRemoteWithdrawalUpdatesOnlyTheSignedInOwnersConsent() async throws {
        for sameOwner in [true, false] {
            let fixture = try IntroductionFixture([.waiting, .failure(404)])
            await fixture.start()
            let original = try #require(fixture.store.profile)
            var remote = original
            if !sameOwner { remote.userId = UUID() }
            remote.aiConsentAt = nil
            remote.aiConsentVersion = nil
            remote.wakeMinutes += 30
            await fixture.endpoint.setProfile(remote)
            await fixture.session.check()
            #expect(fixture.exchange == nil)
            #expect(fixture.store.profile?.userId == original.userId)
            #expect(fixture.store.profile?.wakeMinutes == original.wakeMinutes)
            #expect(fixture.store.profile?.allowsAdditionalAI == !sameOwner)
            if !sameOwner { #expect(fixture.session.screen == .problem(.signedOut, nil)) }
            #expect(await fixture.endpoint.otherPaths == ["GET /v1/me"])
        }
    }

    @Test(arguments: [401, 403, 404, 410])
    func aLostGrantOrExpiredConversationDoesNotLeaveCandidatesOnScreen(_ status: Int) async throws {
        let fixture = try IntroductionFixture([.ready, .failure(status)])
        await fixture.start()
        let previous = try #require(fixture.exchange?.current)
        await fixture.session.check()
        #expect(fixture.exchange == nil)
        await fixture.session.answer(previous, accept: true)
        await fixture.session.check()
        #expect(await fixture.endpoint.methods == ["POST", "GET"])
    }

    @Test func anotherSessionOrAnExpiredReplyCannotReplaceTheQuestion() async throws {
        for outcome in [IntroductionEndpoint.Reply.wrongID, .expired] {
            let fixture = try IntroductionFixture([.waiting, outcome])
            await fixture.start()
            await fixture.session.check()
            #expect(fixture.exchange == nil)
            #expect(await fixture.endpoint.methods == ["POST", "GET"])
        }
    }

    @Test func permissionAccountAndRevocationChangesRemoveThePreviousOwnersReply() async throws {
        for change in ["consent", "owner", "signOut", "revoke"] {
            let fixture = try IntroductionFixture([.ready])
            await fixture.start()
            let item = try #require(fixture.exchange?.current)
            switch change {
            case "consent": fixture.store.profile?.aiConsentAt = nil
            case "owner": fixture.store.profile?.userId = UUID()
            case "signOut": fixture.store.schedulingStopped = true
            default: await fixture.store.agentConnections.revoke(fixture.endpoint.connectionID)
            }
            fixture.session.validateAccess()
            #expect(fixture.exchange == nil)
            #expect(fixture.session.choices.isEmpty)
            await fixture.session.answer(item, accept: true)
            #expect(await fixture.endpoint.methods == ["POST"])
            #expect(await fixture.endpoint.otherPaths.isEmpty)
        }
    }
}
