import Foundation
import Testing
@testable import FELSMATA

/// 契約どおりに答えるサーバーの代役。相手の AI の答えは、テストが `turns` を足して進める。
actor TalkServer {
    struct Request: Equatable {
        let method: String
        let path: String
        let body: String
    }

    private static let serverURL = "https://work.invalid/mcp"
    static let link = serverURL + "?k=fma_" + String(repeating: "b", count: 43)

    let connection = UUID()
    let introduction = UUID()
    private let fallback = SampleServer()
    private var phase = Introduction.Phase.waiting
    private var pendingLink = false
    private var turns: [Introduction.Turn] = []
    private var address = link
    private var refusals: [String: Int] = [:]
    private var beforeReply: (method: String, action: @MainActor @Sendable () async -> Void)?
    private(set) var requests: [Request] = []

    /// 元の文の 1 文字以上を、印に置き換えただけの文か。
    static func accepts(_ text: String, for original: String) -> Bool {
        let parts = text.components(separatedBy: NameMask.symbol).map(NSRegularExpression.escapedPattern)
        return original.range(of: "^\(parts.joined(separator: ".+"))$", options: .regularExpression) != nil
    }

    /// 話し終えたときの用件は、受け取れる件数まで候補の ID を持つ。
    func answer(_ question: Introduction.Question, _ texts: [String], then phase: Introduction.Phase = .talking, candidates: Int = .max) {
        self.phase = phase
        turns.append(.init(question: question, ask: "\(question.rawValue)？", state: .answered, items: texts.enumerated().map {
            .init(id: UUID(), text: $1, basis: .userSaid, evidence: nil, dueOn: nil, answer: .pending, masked: false,
                  createdTask: question == .tasks && phase == .review && $0 < candidates ? UUID() : nil)
        }))
    }

    func issue(_ address: String) { self.address = address }
    func activateLink() { pendingLink = false }
    func refuse(_ method: String, with status: Int?) { refusals[method] = status }
    func before(_ method: String, _ action: @escaping @MainActor @Sendable () async -> Void) { beforeReply = (method, action) }
    func bodies(_ method: String, _ suffix: String = "") -> [String] {
        requests.filter { $0.method == method && $0.path.hasSuffix(suffix) }.map(\.body)
    }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = try #require(request.url)
        let method = try #require(request.httpMethod)
        func reply(_ json: String, status: Int = 200) throws -> (Data, HTTPURLResponse) {
            guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil) else {
                throw APIClient.Failure.offline
            }
            return (Data(json.utf8), response)
        }
        guard url.path.hasPrefix("/v1/mcp/") else {
            // 対話は PUT を使わない。設定の保存だけを断れる。
            if method == "PUT", let status = refusals[method] { return try reply(#"{"error":"refused"}"#, status: status) }
            return try await fallback.respond(to: request)
        }
        let body = request.httpBody ?? Data()
        requests.append(.init(method: method, path: url.path, body: String(decoding: body, as: UTF8.self)))
        if url.path == "/v1/mcp/connections" {
            let connections = pendingLink ? "[]" : """
            [{"id":"\(connection)","client_name":"Codex","redirect_host":"","created_at":"2026-01-01T00:00:00Z",\
            "last_used_at":null,"last_schedule_read_at":null,"can_prepare":true,"can_introduce":true}]
            """
            return try reply(#"{"server_url":"\#(Self.serverURL)","connections":\#(connections)}"#)
        }
        if let status = refusals[method] { return try reply(#"{"error":"refused"}"#, status: status) }
        if url.path == "/v1/mcp/links" {
            pendingLink = true
            return try reply(#"{"connectionId":"\#(connection)","url":"\#(address)","expiresAt":"2099-01-01T00:00:00Z"}"#, status: 201)
        }
        if method == "DELETE" { return try reply("{}", status: 204) }
        if method == "PATCH" {
            struct Decision: Decodable { let item: UUID; let accept: Bool; let text: String }
            let decision = try JSONDecoder().decode(Decision.self, from: body)
            for turn in turns.indices {
                for item in turns[turn].items.indices where turns[turn].items[item].id == decision.item {
                    guard Self.accepts(decision.text, for: turns[turn].items[item].text) else {
                        return try reply(#"{"error":"invalid_input"}"#, status: 400)
                    }
                    turns[turn].items[item].answer = decision.accept ? .accepted : .declined
                }
            }
            if phase == .review, !turns.flatMap(\.items).contains(where: { $0.answer == .pending }) { phase = .done }
        }
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        encoder.dateEncodingStrategy = .iso8601
        let session = Introduction(id: introduction, phase: phase, expiresAt: .now.addingTimeInterval(1800), client: .codex,
                                   sourceLabel: "Codex", speechEnabled: false, turns: turns)
        let json = String(decoding: try encoder.encode(session), as: UTF8.self)
        if let (awaited, action) = beforeReply, awaited == method {
            beforeReply = nil
            await action()
        }
        return try reply(json, status: method == "POST" ? 201 : 200)
    }
}

@MainActor
final class TalkFixture {
    let server = TalkServer()
    let database: LocalDatabase
    private let api: APIClient
    /// 対話は `Store` を弱く持つので、確かめているあいだはここで残す。
    private var stores: [Store] = []

    init(database: LocalDatabase? = nil) throws {
        self.database = try database ?? LocalDatabase(path: nil)
        let server = server
        api = APIClient(baseURL: try #require(URL(string: "https://work.invalid")), accessToken: { "test" },
                        transport: { try await server.respond(to: $0) })
    }

    func store(sources: DeviceSources = .live) -> Store {
        let store = Store(api: api, database: database, sources: sources)
        store.profile = ProfileDTO(userId: database.owner ?? UUID(), displayName: "ナギ", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 450,
                                   metricSources: MetricSources(), onboardedAt: "2026-01-01T00:00:00Z",
                                   aiConsentVersion: AIConsent.currentVersion, aiConsentAt: "2026-01-01T00:00:00Z")
        stores.append(store)
        return store
    }
}
