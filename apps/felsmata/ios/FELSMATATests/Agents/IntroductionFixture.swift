import Foundation
import Testing
@testable import FELSMATA

actor IntroductionEndpoint {
    enum Reply {
        case waiting, opened, ready, second, declinedTask, savedMemory, done, lost, closed, wrongID, expired
        case failure(Int), requiresReplacement
    }

    struct Decision: Decodable, Equatable {
        let key: String
        let accept: Bool
    }

    let connectionID = UUID()
    let sessionID = UUID()
    let memoryKey = UUID().uuidString.lowercased()
    let previousID = UUID()
    let pendingContextID = UUID()
    private var awaitingReplacement = false
    private var replacement: String {
        """
        {"target":"memory","id":"\(previousID)","before":"本文を先に書く","relation":"contradicts"}
        """
    }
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
            if url.path == "/v1/context", awaitingReplacement {
                #expect(method == "GET")
                let question = "前は「本文を先に書く」と聞きました。今は「見出しを決める」ですか？"
                return try response("""
                {"pending":[{"id":"\(UUID())","kind":"project","statement":"発表の準備","basis":"inferred","status":"pending"},
                {"id":"\(pendingContextID)","kind":"work_style","statement":"\(question)","proposedStatement":"見出しを決める",
                 "question":"\(question)","replacement":\(replacement),"basis":"inferred","status":"pending"}]}
                """)
            }
            return try await fallback(request)
        }
        methods.append(method)
        #expect(url.query == "v=2")
        if method == "POST" {
            #expect(url.path == "/v1/mcp/introductions")
            let body = try JSONDecoder().decode([String: UUID].self, from: #require(request.httpBody))
            #expect(body == ["connectionId": connectionID])
        } else {
            #expect(url.path == "/v1/mcp/introductions/\(sessionID.uuidString.lowercased())")
            if method == "PATCH" {
                let body = try #require(request.httpBody)
                let values = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
                #expect(Set(values.keys) == ["key", "accept"])
                decisions.append(try JSONDecoder().decode(Decision.self, from: body))
            } else {
                #expect(method == "GET" || method == "DELETE")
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
        case .savedMemory, .requiresReplacement:
            phase = "done"
            first = "declined"
            second = "accepted"
            if case .requiresReplacement = reply { awaitingReplacement = true }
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
        let change = awaitingReplacement ? """
        ,"pending_context_id":"\(pendingContextID)","replacement":\(replacement)
        """ : ""
        let items = phase == "waiting" || phase == "opened" ? "" : """
        {"key":"report","text":"レポートを書く","kind":"task","basis":"user_said","due_on":"2028-02-29","answer":"\(first)",
         "question":"いま、どんな仕事を進めていますか？","evidence":null,"first":true},
        {"key":"\(memoryKey)","text":"見出しを決める","kind":"preference","basis":"inferred","due_on":null,"answer":"\(second)",
         "question":"どんな進め方が合っていますか？","evidence":"前回も見出しから書き始めた","first":true\(change)}
        """
        return try response("""
        {"id":"\(id)","phase":"\(phase)","expires_at":"\(Timestamp.format(expires))","speech_enabled":false,
         "source_label":"A","items":[\(items)]}
        """)
    }
}

@MainActor
struct IntroductionFixture {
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
