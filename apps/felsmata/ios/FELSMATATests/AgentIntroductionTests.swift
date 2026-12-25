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
}
