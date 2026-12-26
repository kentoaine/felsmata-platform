import Foundation
import Testing
@testable import FELSMATA

/// 見本のサーバーの手前で、指定した経路だけ失敗させる。
actor ContextServer {
    struct Request {
        let line: String
        let body: Data
    }

    private(set) var requests: [Request] = []
    private var failures: [String: (Int, String)] = [:]
    private let sample = SampleServer()

    /// 通信そのものの失敗は 0、サーバーの拒否はその状態コード。
    func fail(_ line: String, status: Int = 0, code: String = "refused") { failures[line] = (status, code) }
    func recover() { failures = [:] }
    func bodies(_ line: String) -> [Data] { requests.filter { $0.line == line }.map(\.body) }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let line = "\(request.httpMethod ?? "") \(request.url?.path ?? "")"
        requests.append(Request(line: line, body: request.httpBody ?? Data()))
        if let (status, code) = failures[line] {
            guard status > 0, let url = request.url,
                  let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil) else {
                throw APIClient.Failure.offline
            }
            return (try JSONEncoder().encode(["error": code]), response)
        }
        return try await sample.respond(to: request)
    }

    @MainActor
    func store(inbox: SharedInbox? = nil, events: [BusyInterval] = [], consent: Bool = true) async throws -> Store {
        let base = try #require(SampleData.store())
        var sources = base.sources
        sources.sharedInbox = inbox
        sources.events = { start, end in events.filter { $0.end > start && $0.start < end } }
        let api = APIClient(baseURL: base.api.baseURL, accessToken: { "sample" }, transport: { try await self.respond(to: $0) })
        let store = Store(api: api, database: base.database, sources: sources)
        await store.load()
        if consent { try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true))) }
        return store
    }
}

private let ingestion = "POST /v1/ingestions"

@MainActor
struct ContextIntakeTests {
    private func json(_ data: Data) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func pastedTextBecomesInboxTasksAndQuestionsToConfirm() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let tasks = store.tasks.map(\.id), waiting = store.intake.pending.count
        let now = try #require(Timestamp.parse("2026-12-23T09:00:00+09:00"))
        store.intake.presented = .paste
        store.intake.paste.text = "  来週レポート提出\n集中するのは朝がいい\n"
        await store.submitIntake(.paste, now: now)

        #expect(store.inbox.contains { $0.title == "来週レポート提出" })
        #expect(store.tasks.map(\.id) == tasks)
        #expect(store.intake.pending.count == waiting + 1)
        #expect(store.intake.pending.last?.statement == "集中するのは朝がいい")
        #expect(store.intake.paste.text.isEmpty)
        #expect(store.intake.presented == nil && store.tab == .home && store.showsConfirmations)
        let bodies = await server.bodies(ingestion)
        let body = try json(#require(bodies.first))
        #expect(body["text"] as? String == "来週レポート提出\n集中するのは朝がいい")
        #expect(body["source"] as? String == "paste")
        #expect(body["now"] as? String == Timestamp.format(now))
    }

    @Test(arguments: ["本名：架空", "住所は架空町", "test＠example.invalid", "名\u{200b}前：見本", "HRV 70", "睡眠時間は６時間",
                      "000-0000-0000", "＋８１ ００ ００００ ００００"])
    func sensitiveTextStaysEditableOnThePhone(text: String) async throws {
        let server = ContextServer()
        let store = try await server.store()
        store.intake.paste.text = text
        await store.submitIntake(.paste)
        #expect(await server.bodies(ingestion).isEmpty)
        #expect(store.intake.paste.text == text)
        #expect(store.intake.paste.phase == .personalData)
        #expect(!store.intake.paste.canSend)
        store.intake.paste.text = "テロップを直す"
        #expect(store.intake.paste.canSend)
        await store.submitIntake(.paste)
        #expect(await server.bodies(ingestion).count == 1)
    }

    @Test func serverPrivacyCheckAlsoRequiresAnEdit() async throws {
        let server = ContextServer()
        let store = try await server.store()
        store.intake.paste.text = "資料を送る"
        await server.fail(ingestion, status: 422, code: "personal_data")
        await store.submitIntake(.paste)
        #expect(store.intake.paste.text == "資料を送る")
        #expect(store.intake.paste.phase == .personalData)
        await store.submitIntake(.paste)
        #expect(await server.bodies(ingestion).count == 1)
        await server.recover()
        store.intake.paste.text = "資料をまとめる"
        await store.submitIntake(.paste)
        #expect(store.intake.paste.text.isEmpty)
    }

    @Test(arguments: [0, 502])
    func failureKeepsTheTextAndRetryingAddsNothingTwice(status: Int) async throws {
        let server = ContextServer()
        let store = try await server.store()
        let inbox = store.inbox.count
        store.intake.presented = .paste
        store.intake.paste.text = "資料を送る"
        await server.fail(ingestion, status: status)
        await store.submitIntake(.paste)
        #expect(store.intake.paste.text == "資料を送る")
        #expect(store.intake.paste.phase == .failed)
        #expect(store.intake.presented == .paste)
        #expect(store.inbox.count == inbox)

        await server.recover()
        await store.submitIntake(.paste)
        store.intake.paste.text = "資料を送る"
        await store.submitIntake(.paste)
        #expect(store.inbox.count == inbox + 1)
        #expect(store.intake.paste.text.isEmpty)
    }

    @Test func nothingLeavesThePhoneWithoutConsent() async throws {
        let server = ContextServer()
        let store = try await server.store(consent: false)
        store.intake.paste.text = "資料を送る"
        await store.submitIntake(.paste)
        #expect(await server.bodies(ingestion).isEmpty)
        #expect(store.intake.paste.text == "資料を送る")

        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        await store.submitIntake(.paste)
        #expect(await server.bodies(ingestion).count == 1)
    }

    @Test func aRefusalReadsConsentAgain() async throws {
        let server = ContextServer()
        let store = try await server.store(consent: false)
        store.profile?.aiConsentVersion = AIConsent.currentVersion
        store.profile?.aiConsentAt = Timestamp.format(.now)
        await server.fail(ingestion, status: 403)
        store.intake.paste.text = "資料を送る"
        await store.submitIntake(.paste)
        #expect(store.profile?.allowsAdditionalAI == false)
        #expect(store.intake.paste.text == "資料を送る")
    }

    @Test(arguments: [("", false), (" \n", false), ("a", true), ("動画01234567の字幕を直す", true),
                      (String(repeating: "あ", count: 8000), true),
                      (String(repeating: "あ", count: 8001), false)])
    func onlyTextTheServerAcceptsIsSent(text: String, sent: Bool) async throws {
        let server = ContextServer()
        let store = try await server.store()
        store.intake.paste.text = text
        #expect(store.intake.paste.canSend == sent)
        await store.submitIntake(.paste)
        #expect(await server.bodies(ingestion).isEmpty != sent)
        if !sent { #expect(store.intake.paste.text == text) }
    }
}

@MainActor
struct SharedInboxTests {
    private func folder() -> URL { FileManager.default.temporaryDirectory.appending(path: UUID().uuidString) }

    private func entry(_ text: String, at seconds: TimeInterval) throws -> SharedInbox.Entry {
        try #require(SharedInbox.Entry(parts: [text], receivedAt: Date(timeIntervalSince1970: seconds)))
    }

    @Test func sharedPartsBecomeOneTextWithoutRepeats() {
        func text(_ parts: [String]) -> String? { SharedInbox.Entry(parts: parts)?.text }
        #expect(text(["記事の題名", "https://example.com/a"]) == "記事の題名\nhttps://example.com/a")
        #expect(text(["https://example.com/a", "読む https://example.com/a", " "]) == "読む https://example.com/a")
        #expect(text(["同じ文", "同じ文\n"]) == "同じ文")
        #expect(text([" ", "\n"]) == nil)
        #expect(text([]) == nil)
    }

    @Test func entriesSurviveInOrderUntilEachIsRemoved() throws {
        let inbox = SharedInbox(directory: folder())
        #expect(inbox.entries().isEmpty)
        let late = try entry("後", at: 20), early = try entry("先", at: 10)
        try inbox.add(late)
        try inbox.add(early)
        #expect(SharedInbox(directory: inbox.directory).entries() == [early, late])
        try inbox.remove(early.id)
        try inbox.remove(early.id)
        #expect(inbox.entries() == [late])

        try Data("壊れた1件".utf8).write(to: inbox.directory.appending(path: "broken.json"))
        #expect(inbox.entries() == [late])
        try inbox.removeAll()
        try inbox.removeAll()
        #expect(!FileManager.default.fileExists(atPath: inbox.directory.path))
    }

    @Test func sharedTextsAreSentOneByOneAndLeaveOnlyAfterTheyArrive() async throws {
        let inbox = SharedInbox(directory: folder())
        let server = ContextServer()
        let store = try await server.store(inbox: inbox)
        let before = store.inbox.count
        try inbox.add(entry("資料を送る", at: 10))
        try inbox.add(entry("本を返す", at: 20))
        #expect(store.intake.shared.isEmpty)
        store.readSharedInbox()
        #expect(store.intake.shared.count == 2)
        #expect(await server.bodies(ingestion).isEmpty)

        store.intake.paste.text = "書きかけ"
        await server.fail(ingestion)
        await store.submitShared()
        #expect(store.intake.share.text == "資料を送る")
        #expect(store.intake.presented == .share)
        #expect(inbox.entries().count == 2)

        await server.recover()
        await store.submitShared()
        #expect(inbox.entries().isEmpty && store.intake.shared.isEmpty)
        #expect(Set(store.inbox.map(\.title)).isSuperset(of: ["資料を送る", "本を返す"]))
        #expect(store.inbox.count == before + 2)
        #expect(store.intake.presented == nil)
        #expect(store.intake.paste.text == "書きかけ")
        let sources = try await server.bodies(ingestion).map { try APIClient.decoder.decode(IngestionInput.self, from: $0).source }
        #expect(Set(sources) == ["share"])
    }

    @Test func shareStopsAtTheFirstRestrictedEntryAndResumesAfterCorrection() async throws {
        let inbox = SharedInbox(directory: folder())
        let server = ContextServer()
        let store = try await server.store(inbox: inbox)
        try inbox.add(entry("先に骨子を作る", at: 10))
        try inbox.add(entry("メールはtest@example.invalid", at: 20))
        try inbox.add(entry("提出先を確認", at: 30))
        store.readSharedInbox()
        await store.submitShared()
        #expect(store.intake.share.phase == .personalData)
        #expect(await server.bodies(ingestion).count == 1)
        #expect(inbox.entries().count == 2)
        store.intake.share.text = "メールの下書き"
        await store.submitShared()
        #expect(inbox.entries().isEmpty)
        let texts = try await server.bodies(ingestion).map { try APIClient.decoder.decode(IngestionInput.self, from: $0).text }
        #expect(texts == ["先に骨子を作る", "メールの下書き", "提出先を確認"])
    }

    @Test func erasingTheDeviceRecordsRemovesUnsentTexts() async throws {
        let inbox = SharedInbox(directory: folder())
        let store = try await ContextServer().store(inbox: inbox)
        try inbox.add(entry("資料を送る", at: 10))
        store.readSharedInbox()
        store.intake.paste.text = "書きかけ"
        try store.eraseLocalRecords()
        #expect(inbox.entries().isEmpty && store.intake.shared.isEmpty)
        #expect(store.intake.paste.text.isEmpty)
    }
}
