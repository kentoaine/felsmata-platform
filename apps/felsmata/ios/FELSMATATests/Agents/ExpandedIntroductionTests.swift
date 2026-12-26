import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct ExpandedIntroductionTests {
    private func decode(_ items: [String]) throws -> AgentIntroduction {
        let json = """
        {"id":"\(UUID())","phase":"ready","expires_at":"2030-01-01T01:00:00Z","speech_enabled":true,
         "source_label":"資料のAI","items":[\(items.joined(separator: ","))],"new":true}
        """
        return try APIClient.decoder.decode(AgentIntroduction.Expanded.self, from: Data(json.utf8)).exchange
    }

    private func candidate(_ kind: String, first: Bool, key: String = UUID().uuidString) -> String {
        """
        {"key":"\(key)","kind":"\(kind)","text":"図を先に描く","basis":"inferred","evidence":"前の資料も図から考えた",
         "question":"まず何から始めたい？","due_on":null,"answer":"pending","first":\(first),"unknown":{}}
        """
    }

    @Test func shippedBuildAsksForSentenceCandidatesAndDisclosesThem() throws {
        #expect(AgentIntroduction.Format.current == .expanded)
        #expect(AgentIntroduction.Format.current.suffix == "?v=2")
        #expect(SettingsCopy.introduction == SettingsCopy.expandedIntroduction)
        #expect(!SettingsCopy.introduction.contains("最大3件"))
        #expect(AgentPrompts.introduction.contains("最大12件返して。文の候補には根拠の一文を添えて。"))
        for phrase in ["最大12件", "種類・本文・根拠", "推測", "締切日", "承認したものだけ", "ElevenLabs", "定型文だけ"] {
            #expect(SettingsCopy.expandedIntroduction.contains(phrase))
        }
    }

    @Test func theFirstRoundUsesTheSourceQuestionEvidenceAndOnlyRecognizedMarkedItems() throws {
        let exchange = try decode([
            candidate("schedule", first: false), candidate("other", first: true), "null",
            candidate("habit", first: true), candidate("preference", first: true),
            candidate("task", first: true), #"{"kind":"task","first":true}"#,
        ])
        #expect(exchange.firstItems.map(\.label) == ["習慣", "好み", "タスク"])
        #expect(exchange.remaining == 4)
        let item = try #require(exchange.firstPending)
        #expect(item == exchange.current && !item.hasFixedSpeech)
        let dialogue = exchange.dialogue(for: item, client: "予備の名前")
        #expect(dialogue.source == "資料のAI")
        #expect(dialogue.inferred && dialogue.evidence == "前の資料も図から考えた")
        #expect(dialogue.question == "まず何から始めたい？" && dialogue.answer == "図を先に描く")
        let extra = try decode((0...12).map { _ in candidate("preference", first: true) })
        #expect(extra.firstItems.count == 5 && extra.items.count == 12)
        let onlyLater = try decode([candidate("schedule", first: false), candidate("other", first: true)])
        #expect(onlyLater.firstFinished && onlyLater.current?.label == "予定")
        let empty = try decode([candidate("other", first: true)])
        #expect(empty.firstFinished && empty.current == nil)
    }

    @Test func onlyFixedTopicsCanReachSpeech() async throws {
        let fixed = """
        {"key":"report","kind":"task","text":"レポートを書く","basis":"user_said","evidence":null,
         "question":"いまの作業は？","due_on":"2028-02-29","answer":"pending","first":true}
        """
        let exchange = try decode([fixed, fixed, fixed.replacingOccurrences(of: "2028-02-29", with: "2027-02-29")])
        #expect(exchange.items.count == 1)
        #expect(exchange.current?.hasFixedSpeech == true)
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await #expect(throws: APIClient.Failure.server(status: 400, code: "invalid_topic")) {
            try await store.api.introductionSpeech(exchange.id, topic: UUID().uuidString)
        }
        #expect(await server.requests.isEmpty)
    }

    @Test func v2FixtureAnswersByKeyThenHandsTheUnmarkedItemToToday() async throws {
        let sample = try #require(SampleData.store(scene: .firstPlan))
        let sessionID = UUID()
        let key = UUID().uuidString.lowercased()
        let later = candidate("schedule", first: false)
        let first = candidate("preference", first: true, key: key)
        var api = sample.api
        let fallback = api.transport
        api.transport = { request in
            let url = try #require(request.url)
            guard url.path.hasPrefix("/v1/mcp/introductions") else { return try await fallback(request) }
            #expect(url.query == "v=2")
            if request.httpMethod == "POST" {
                #expect(url.path == "/v1/mcp/introductions")
            } else {
                #expect(url.path == "/v1/mcp/introductions/\(sessionID.uuidString.lowercased())")
            }
            let answer = request.httpMethod == "PATCH"
            if answer {
                let body = try #require(request.httpBody)
                let values = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
                #expect(Set(values.keys) == ["key", "accept"])
                #expect(values["key"] as? String == key)
                #expect(values["accept"] as? Bool == false)
            }
            let current = answer ? first.replacingOccurrences(of: "pending", with: "declined") : first
            let reply = """
            {"id":"\(sessionID)","phase":"ready","expires_at":"\(Timestamp.format(.now.addingTimeInterval(900)))",
             "speech_enabled":false,"source_label":"資料のAI","items":[\(later),\(current)]}
            """
            let http = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (Data(reply.utf8), http)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        let session = AgentIntroductionSession(store: store, format: .expanded)
        await session.resume()
        await session.start(try #require(session.choices.first).id)
        await session.check()
        let item = try #require(store.confirmations.introductions.first?.item)
        #expect(item.topic == key && item.label == "好み")
        await session.answer(item, accept: false)
        guard case .conversation(_, let exchange) = session.screen else { Issue.record("初回確認に失敗"); return }
        #expect(exchange.firstFinished && exchange.phase == .ready && exchange.remaining == 1)
        #expect(exchange.firstItems.map(\.answer) == [.declined])
        #expect(store.confirmations.introductions.first?.item.label == "予定")
    }
}
