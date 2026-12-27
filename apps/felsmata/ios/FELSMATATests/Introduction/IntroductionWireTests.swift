import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct IntroductionWireTests {
    /// サーバーが返す形の見本。値は作り物。
    private static let session = """
    {"id":"10000000-0000-4000-8000-000000000001","phase":"talking","expires_at":"2027-01-05T08:30:00+09:00","client":"grok_build",\
    "source_label":"Grok Build","speech_enabled":true,"turns":[\
    {"question":"tasks","ask":"近いうちにやることと、締切は？","state":"answered","items":[\
    {"id":"20000000-0000-4000-8000-000000000002","text":"字幕を確認する","basis":"user_said","evidence":"上映前に見直す","due_on":"2027-01-09",\
    "answer":"exists","masked":false,"created_task":null},\
    {"id":"20000000-0000-4000-8000-000000000003","text":"＊＊＊の資料を選ぶ","basis":"inferred","evidence":null,"due_on":null,\
    "answer":"pending","masked":true,"created_task":null}]},\
    {"question":"routine","ask":"毎週きまっている予定は？","state":"answered","items":[]},\
    {"question":"rhythm","ask":"集中しやすい時間帯は？","state":"asked","items":[]}]}
    """

    @Test func readsTheSessionAndPutsItInSpeakingOrder() throws {
        let introduction = try APIClient.decoder.decode(Introduction.self, from: Data(Self.session.utf8))
        #expect(introduction.client == .grokBuild && introduction.awaitsAgent)
        #expect(introduction.items.map(\.answer) == [.exists, .pending])
        #expect(introduction.items.first?.dueOn == "2027-01-09")
        let ids = introduction.items.map(\.id.uuidString)
        #expect(introduction.lines.map(\.id) == ["tasks", ids[0], ids[1], "routine", "routine-unknown", "rhythm"])
        #expect(introduction.lines.map { $0.speech == nil } == [false, false, false, false, true, false])
    }

    @Test func readsProjectsAndFollowUpsAndMasksNamesInThem() throws {
        let json = Self.session
            .replacing(#""due_on":"2027-01-09","#, with: #""due_on":"2027-01-09","project":"田中さんの共同研究","#)
            .replacing(#""state":"answered","items":[]"#,
                       with: #""state":"answered","items":[],"follow_ups":[{"ask":"田中さんとの打ち合わせは毎週？","state":"asked"}]"#)
        let introduction = try APIClient.decoder.decode(Introduction.self, from: Data(json.utf8)).masked(by: NameMask(ownNames: []))
        #expect(introduction.items.map(\.project) == ["＊＊＊さんの共同研究", nil])
        #expect(introduction.turns.map(\.followUps) == [[], [.init(ask: "＊＊＊さんとの打ち合わせは毎週？", state: .asked)], []])
    }

    @Test func readsEightTurnsOfTwelveItems() throws {
        let item = """
        {"id":"20000000-0000-4000-8000-000000000002","text":"字幕を確認する","basis":"user_said","evidence":null,"due_on":null,\
        "answer":"pending","masked":false,"created_task":null,"project":null}
        """
        let turns = Introduction.Question.allCases.map { question in
            """
            {"question":"\(question.rawValue)","ask":"問い","state":"answered","follow_ups":[],\
            "items":[\(Array(repeating: item, count: 12).joined(separator: ","))]}
            """
        }
        let json = """
        {"id":"10000000-0000-4000-8000-000000000001","phase":"review","expires_at":"2027-01-05T08:30:00+09:00","client":"codex",\
        "source_label":"Codex","speech_enabled":false,"turns":[\(turns.joined(separator: ","))]}
        """
        let introduction = try APIClient.decoder.decode(Introduction.self, from: Data(json.utf8))
        #expect(introduction.turns.map(\.question.rawValue) == ["role", "projects", "people", "tasks", "routine", "rhythm", "blockers", "tools"])
        #expect(introduction.items.count == 96)
    }

    @Test func unknownClientKeepsTheTalkReadable() throws {
        let json = Self.session.replacing("grok_build", with: "future_app")
        let introduction = try APIClient.decoder.decode(Introduction.self, from: Data(json.utf8))
        #expect(introduction.client == .other && introduction.turns.count == 3)
    }

    @Test func upgradingKeepsThePreviousEntriesAndDiscardsAnUnreadableHandoff() throws {
        let queue = try DatabaseQueue()
        let migrator = LocalDatabase.migrator
        try migrator.migrate(queue, upTo: "introductionProgress")
        let old = ["claudeApp", "muse", "claudeCode", "codex", "grokBuild", "other", "unreadable"]
        try queue.write { db in
            for (index, entry) in old.enumerated() {
                try db.execute(sql: """
                    INSERT INTO introductionProgress (introduction, connection, entry, followUp, shown, kept)
                    VALUES (?, ?, ?, 0, ?, '[]')
                    """, arguments: [UUID(), UUID(), entry, index])
            }
        }
        try migrator.migrate(queue)
        let saved = try queue.read { db in try IntroductionProgress.order(Column("shown")).fetchAll(db) }
        #expect(saved.map(\.entry) == [.claude, .muse, .claudeCode, .codex, .grokBuild, .other])
        #expect(saved.allSatisfy { $0.handoff == .ready })
    }

    @Test func sendsLowercaseIdentifiersInEveryRequest() async throws {
        actor Sent {
            var requests: [URLRequest] = []
            func add(_ request: URLRequest) { requests.append(request) }
        }
        let sent = Sent()
        let url = try #require(URL(string: "https://work.invalid"))
        let api = APIClient(baseURL: url, accessToken: { "test" }, transport: { request in
            await sent.add(request)
            let audio = request.url?.path.hasSuffix("/speech") == true
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": audio ? "audio/mpeg" : "application/json"])
            return (Data(Self.session.utf8), try #require(response))
        })
        let id = UUID(), item = UUID()
        _ = try await api.startIntroduction(.init(connectionId: id))
        _ = try await api.answerIntroduction(id, .init(item: item, accept: true, text: "＊＊＊の図"))
        _ = try await api.speech(.item(item, text: "＊＊＊の図"), in: id)
        _ = try await api.speech(.question(.role), in: id)
        let path = "/v1/mcp/introductions/\(id.uuidString.lowercased())"
        let requests = await sent.requests
        #expect(requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" } ==
                ["POST /v1/mcp/introductions", "PATCH \(path)", "POST \(path)/speech", "POST \(path)/speech"])
        let bodies = try requests.map { try JSONDecoder().decode([String: AnyValue].self, from: $0.httpBody ?? Data()) }
        #expect(bodies[0] == ["connectionId": .text(id.uuidString.lowercased()), "questions": .list(Introduction.Question.allCases.map(\.rawValue))])
        #expect(bodies[1] == ["item": .text(item.uuidString.lowercased()), "accept": .flag(true), "text": .text("＊＊＊の図")])
        #expect(bodies[2] == ["item": .text(item.uuidString.lowercased()), "text": .text("＊＊＊の図")])
        #expect(bodies[3] == ["question": .text("role")])
    }

    @Test func neverPlaysAnErrorAnEmptyFileOrALargeResponse() async throws {
        let url = try #require(URL(string: "https://work.invalid"))
        func answer(_ type: String, _ payload: Data, status: Int = 200) async throws -> Data {
            let api = APIClient(baseURL: url, accessToken: { "test" }, transport: { _ in
                (payload, try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": type])))
            })
            return try await api.speech(.question(.role), in: UUID())
        }
        #expect(try await answer("audio/mpeg", Data([1, 2, 3])) == Data([1, 2, 3]))
        for (type, payload) in [("application/json", Data("{}".utf8)), ("audio/mpeg", Data()),
                                ("audio/mpeg", Data(repeating: 0, count: 512_001))] {
            await #expect(throws: APIClient.Failure.server(status: 200, code: "invalid_audio")) { try await answer(type, payload) }
        }
        await #expect(throws: APIClient.Failure.server(status: 403, code: "speech_disabled")) {
            try await answer("application/json", Data(#"{"error":"speech_disabled"}"#.utf8), status: 403)
        }
    }

    private enum AnyValue: Decodable, Equatable {
        case text(String), flag(Bool), list([String])

        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer()
            if let flag = try? value.decode(Bool.self) { self = .flag(flag) }
            else if let list = try? value.decode([String].self) { self = .list(list) }
            else { self = .text(try value.decode(String.self)) }
        }
    }
}
