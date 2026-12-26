import Foundation
import Testing
@testable import FELSMATA

struct AgentIntroductionTests {
    private func response(_ phase: String, items: String = "", speech: Bool = false) throws -> AgentIntroduction {
        let data = Data("""
        {"id":"\(UUID())","phase":"\(phase)","expires_at":"2030-01-01T00:00:00.000Z",
        "speech_enabled":\(speech),"items":[\(items)]}
        """.utf8)
        return try APIClient.decoder.decode(AgentIntroduction.self, from: data)
    }

    private func item(_ topic: String, answer: String = "pending", due: String? = nil,
                      kind: String = "task", basis: String = "user_said") -> String {
        let date = due.map { "\"\($0)\"" } ?? "null"
        return """
        {"topic":"\(topic)","text":"見出しを決める","kind":"\(kind)","basis":"\(basis)",
        "due_on":\(date),"answer":"\(answer)"}
        """
    }

    @Test func onlyWaitingForTheComputerNeedsPolling() throws {
        for phase in ["waiting", "opened"] {
            let exchange = try response(phase)
            #expect(exchange.awaitsReply)
            #expect(exchange.current == nil)
            #expect(!exchange.speechEnabled)
        }
        let exchange = try response("ready", items: item("draft", due: "2028-02-29"), speech: true)
        #expect(!exchange.awaitsReply)
        #expect(exchange.speechEnabled)
        #expect(exchange.current?.dueOn == "2028-02-29")
        #expect(exchange.current?.basis == .userSaid)
        #expect(exchange.current?.kind == .task)
        #expect(try !response("done").awaitsReply)
    }

    @Test func onlyTheFirstUnansweredItemIsOffered() throws {
        let memory = """
        {"topic":"approach","text":"見出しから決める","kind":"memory","basis":"inferred",
        "due_on":null,"answer":"pending"}
        """
        let exchange = try response("ready", items: [item("draft", answer: "exists"), memory, item("review")].joined(separator: ","))
        #expect(exchange.current?.topic == "approach")
        #expect(exchange.current?.basis == .inferred)
        #expect(exchange.current?.kind == .memory)
        #expect(exchange.current?.dueOn == nil)
        #expect(exchange.remaining == 2)
        let done = try response("done", items: [
            item("draft", answer: "exists"), item("review", answer: "accepted"), item("edit", answer: "declined")
        ].joined(separator: ","))
        #expect(done.current == nil)
        #expect(done.items.map(\.answer) == [.exists, .accepted, .declined])
        #expect(done.remaining == 0)
    }

    @Test func anUnknownReplacementDoesNotHideTheNextQuestion() throws {
        let unknown = """
        {"topic":"approach","text":"案","kind":"memory","basis":"inferred","answer":"pending",
         "replacement":{"target":"future","id":"\(UUID())","before":"元の案"}}
        """
        let exchange = try response("ready", items: [unknown, item("draft")].joined(separator: ","))
        #expect(exchange.current?.topic == "draft")
        #expect(exchange.remaining == 1)
    }

    @Test func inconsistentResponsesCannotOfferAnAnswer() {
        for (phase, items) in [
            ("ready", ""), ("ready", item("draft", answer: "declined")),
            ("waiting", item("draft")), ("done", item("draft")), ("unknown", ""),
            ("ready", item("draft") + "," + item("draft")),
            ("ready", ["one", "two", "three", "four"].map { item($0) }.joined(separator: ",")),
            ("ready", item("draft", due: "2028-02-29", kind: "memory")),
            ("ready", item("draft", due: "2028-02-29", basis: "inferred")),
            ("ready", item("draft", due: "2027-02-29")), ("ready", item("draft", due: "2027-01-01T00:00:00Z"))
        ] {
            #expect(throws: DecodingError.self) { try response(phase, items: items) }
        }
    }

    @Test func everyOriginalTopicHasAnOnDeviceQuestionAndReply() throws {
        let tasks = ["coursework", "report", "seminar", "video_edit", "captions", "social_draft"]
        let memories = ["student", "research", "creator", "outline_first", "supplied_media", "small_steps", "morning", "evening"]
        var replies = Set<String>()
        for topic in tasks + memories {
            let json = item(topic, kind: tasks.contains(topic) ? "task" : "memory", basis: "inferred")
            let session = try response("ready", items: json)
            let dialogue = session.dialogue(for: try #require(session.current), client: "見本のAI")
            #expect(dialogue.source == "見本のAI")
            #expect(dialogue.question.hasSuffix("？"))
            #expect(dialogue.question != AgentPrompts.introductionQuestion)
            #expect(dialogue.inferred && dialogue.evidence == nil)
            #expect(dialogue.answer != "見出しを決める")
            replies.insert(dialogue.answer)
        }
        #expect(replies.count == 14)
    }

    @MainActor @Test func sampleAnswersAddOnlyTheApprovedTaskAndMemoryAndOpenThePlan() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan, onboarded: false))
        await store.load()
        let session = AgentIntroductionSession(store: store)
        #expect(!session.allowed)
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        await session.resume()
        let client = try #require(session.choices.first)
        await session.start(client.id)
        for (topic, accept) in [("report", true), ("outline_first", false), ("small_steps", true)] {
            guard case .conversation(_, let exchange) = session.screen else { Issue.record("対話を再開できません"); return }
            let item = try #require(exchange.current)
            #expect(item.topic == topic)
            #expect(exchange.firstPending == item && item.hasFixedSpeech)
            let dialogue = exchange.dialogue(for: item, client: client.clientName)
            #expect(dialogue.answer == item.text && dialogue.source == client.clientName)
            if topic == "report" {
                #expect(dialogue.question == "いま、どんな仕事を進めていますか？")
                #expect(dialogue.answer == "レポートを書く" && !dialogue.inferred && dialogue.dueOn != nil)
            } else {
                #expect(dialogue.question == "どんな進め方が合っていますか？")
                #expect(item.label == "好み" && dialogue.inferred == (topic == "outline_first"))
            }
            #expect(store.confirmations.introductions.first?.item == item)
            await session.answer(item, accept: accept)
        }
        guard case .conversation(_, let done) = session.screen else { Issue.record("確認を完了できません"); return }
        #expect(done.phase == .done)
        #expect(done.items.map(\.answer) == [.accepted, .declined, .accepted])
        #expect(store.confirmations.introductions.isEmpty)
        #expect(try await store.memories().map(\.body) == ["紙にメモする", "作業を小さく分けて進めたい"])
        try await store.finishOnboarding(ProfilePatch(onboarded: true))
        let task = try #require(store.tasks.first { $0.title == "レポートを書く" })
        #expect(store.currentPlan(at: store.sources.now())?.blocks.contains { $0.taskId == task.id } == true)
    }
}
