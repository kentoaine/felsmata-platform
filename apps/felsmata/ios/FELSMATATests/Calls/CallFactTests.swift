import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct CallFactTests {
    private func keep(_ texts: [String], for question: Introduction.Question, in store: Store, from start: TimeInterval = 0) throws {
        for (index, text) in texts.enumerated() {
            let item = Introduction.Item(id: UUID(), text: text, basis: .userSaid, evidence: nil, dueOn: nil, answer: .accepted,
                                         masked: false, createdTask: nil)
            try store.memory.keep(item, for: question, from: .codex, at: Date(timeIntervalSince1970: 1_800_000_000 + start + Double(index)))
        }
    }

    private func consenting() throws -> Store { try TalkFixture().store() }

    private func body(_ input: CallStartInput) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
    }

    @Test(arguments: [CallKind.morning, .evening, .checkin, .nudge, .manual, .intake])
    func everyKindOfCallCarriesTheBackground(kind: CallKind) throws {
        let store = try consenting()
        try keep(["大学で研究をしている"], for: .role, in: store)
        try keep(["共同研究の図をまとめている"], for: .projects, in: store)
        try keep(["共同研究の相手に図の案を返す"], for: .people, in: store)
        try keep(["長い文章の書き出し"], for: .blockers, in: store)
        try keep(["図は表計算で作る"], for: .tools, in: store)
        try keep(["レポートを書く"], for: .tasks, in: store)
        try keep(["水曜の午後はゼミ"], for: .routine, in: store)
        try keep(["朝は文章が進みやすい"], for: .rhythm, in: store)
        let body = try body(store.callStartInput(kind: kind))
        #expect(body["kind"] as? String == kind.rawValue)
        #expect(body["personalFacts"] as? [[String: String]] == [
            ["topic": "role", "text": "大学で研究をしている"], ["topic": "project", "text": "共同研究の図をまとめている"],
            ["topic": "person", "text": "共同研究の相手に図の案を返す"], ["topic": "blocker", "text": "長い文章の書き出し"],
            ["topic": "tool", "text": "図は表計算で作る"],
        ])
    }

    @Test func newerFactsComeFirstAndOneLongListDoesNotPushOutTheOthers() throws {
        let store = try consenting()
        try keep((1...30).map { "企画\($0)" }, for: .projects, in: store)
        try keep(["研究をしている", "動画を作っている"], for: .role, in: store)
        try keep(["表計算を使う"], for: .tools, in: store)
        let facts = store.callFacts
        #expect(facts.count == CallFact.limit)
        #expect(facts.prefix(2).map(\.text) == ["動画を作っている", "研究をしている"])
        #expect(facts.filter { $0.topic == .project }.map(\.text) == (10...30).reversed().map { "企画\($0)" })
        #expect(facts.last == CallFact(topic: .tool, text: "表計算を使う"))
    }

    @Test func textStaysWithinTheLimitOfTheServer() throws {
        let store = try consenting()
        try keep([" " + String(repeating: "🎨", count: 150) + " ", "  "], for: .blockers, in: store)
        #expect(store.callFacts.map(\.text) == [String(repeating: "🎨", count: 100)])
    }

    @Test(arguments: [(String?.none, String?.none), ("ai-v3", nil), ("ai-v2", "2026-12-01T00:00:00Z")])
    func nothingIsSentWithoutTheCurrentConsent(version: String?, at: String?) throws {
        let store = try consenting()
        try keep(["研究をしている"], for: .role, in: store)
        #expect(store.callFacts.count == 1)
        store.profile?.aiConsentVersion = version
        store.profile?.aiConsentAt = at
        #expect(store.callFacts.isEmpty)
        #expect(try body(store.callStartInput(kind: .manual))["personalFacts"] == nil)
    }

    @Test func theServerCanAddVariablesForTheVoiceWithoutAnAppUpdate() throws {
        let json = """
        {"call_id":"10000000-0000-4000-8000-000000000001","conversation_token":"voice","call_brain_token":"brain",\
        "variables":{"greeting":"こんにちは","secret__call_token":"tool","call_token":"old","other":"brain"}}
        """
        let response = try APIClient.decoder.decode(CallStartResponse.self, from: Data(json.utf8))
        #expect(response.voiceVariables == ["greeting": "こんにちは", "secret__call_token": "tool"])
    }
}
