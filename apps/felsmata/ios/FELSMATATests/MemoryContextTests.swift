import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct MemoryContextTests {
    @Test(arguments: [false, true])
    func anUnknownReplacementSkipsOneItemInTheSummaryAndPendingCalls(pending: Bool) throws {
        let call = UUID(), good = UUID()
        let header = #"{"id":"\#(call)","kind":"morning","started_at":"2026-12-08T01:00:00Z","summary":""}"#
        let unknown = #"{"target":"future","id":"\#(UUID())","before":"元の案"}"#
        let rows = """
        [{"id":"\(UUID())","call_id":"\(call)","item_group":"memory","title":"新しい案",
          "detail":{"memoryInfo":{"replacement":\(unknown)}}},
         {"id":"\(good)","call_id":"\(call)","item_group":"task","title":"下書き","detail":{}}]
        """
        let review = #"{"call":\#(header),"items":\#(rows)}"#
        let items: [CallItemDTO]
        if pending {
            let list = Data(#"{"calls":[\#(review)]}"#.utf8)
            items = try APIClient.decoder.decode(PendingReviewsResponse.self, from: list).calls.flatMap(\.items)
        } else {
            items = try APIClient.decoder.decode(CallFinishResponse.self, from: Data(review.utf8)).items
        }
        #expect(items.map(\.id) == [good])
        #expect(ReviewSelection(items.compactMap { ReviewItem($0) }).ids == [good])
        let incomplete = Data(#"{"call":\#(header)}"#.utf8)
        #expect(throws: DecodingError.self) { try APIClient.decoder.decode(CallFinishResponse.self, from: incomplete) }
    }

    @Test func readableContextSurvivesAnUnknownReplacement() throws {
        let good = UUID()
        let rows = """
        [{"id":"\(UUID())","kind":"project","statement":"案","basis":"inferred","status":"pending",
          "replacement":{"target":"future","id":"\(UUID())","before":"元の案"}},
         {"id":"\(good)","kind":"project","statement":"下書き","basis":"user_said","status":"pending"}]
        """
        let list = Data(#"{"pending":\#(rows),"accepted":\#(rows)}"#.utf8)
        let context = try APIClient.decoder.decode(ContextResponse.self, from: list)
        #expect(context.pending.map(\.id) == [good])
        #expect(context.accepted?.map(\.id) == [good])
        let intake = Data(#"{"tasks":[],"context":\#(rows)}"#.utf8)
        #expect(try APIClient.decoder.decode(IngestionResponse.self, from: intake).context.map(\.id) == [good])
    }

    @Test func upgradingTheIndexPreservesExistingRecordsWithoutAssigningAnID() throws {
        let queue = try DatabaseQueue()
        let migrator = LocalDatabase.migrator
        try migrator.migrate(queue, upTo: "metricSources")
        try queue.write { db in
            try db.execute(sql: "INSERT INTO memory (at, body, model, vector) VALUES (?, ?, ?, ?)",
                           arguments: [Date.now, "旧版の地図を持つ", "bigram-256", Vectors.data([1, 0])])
        }
        try migrator.migrate(queue)
        let saved = try queue.read { db in try MemoryRecord.fetchAll(db) }
        #expect(saved.map(\.body) == ["旧版の地図を持つ"])
        #expect(saved.first?.serverId == nil)
    }

    @Test func stableIDsWinOverEqualWordsAndUnidentifiedOlderRowsStillMatchThePreviousText() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        let prior = MemoryDTO(id: UUID(), kind: "long", body: "見出しを先に決めてから書く")
        let older = "地図を用意してから調べる"
        try index.remember([prior.body, older])
        try index.identify([prior])
        #expect(try index.all().first(where: { $0.body == prior.body })?.serverId == prior.id)
        try index.remember(changes: [.init(before: prior.body, beforeID: UUID()), .init(before: older, beforeID: UUID())])
        #expect(try index.all().map(\.body) == [prior.body])
        let change = MemoryIndex.Change(before: prior.body, after: "目次を作る", beforeID: prior.id)
        try index.remember(changes: [change])
        try index.remember(changes: [change])
        #expect(try index.all().map(\.body) == ["目次を作る"])
        #expect(try index.all().first?.serverId == nil)
    }

    @Test func replacementQuestionAndIdentityMustReferToTheSameCallMemory() throws {
        let original = UUID()
        let question = "前は「旧版」と聞きました。今は「新版」ですか？"
        let json = """
        {"id":"\(UUID())","call_id":"\(UUID())","item_group":"memory","title":"新版",
         "detail":{"memoryChange":{"action":"update","id":"\(original)","before":"旧版"},
         "memoryInfo":{"contextKind":"fact","basis":"said","confidence":86,"question":"\(question)",
         "replacement":{"target":"memory","id":"\(original)","before":"旧版","relation":"contradicts"}}}}
        """
        var dto = try APIClient.decoder.decode(CallItemDTO.self, from: Data(json.utf8))
        var item = try #require(ReviewItem(dto))
        #expect(item.memoryQuestion == question && !item.on)
        item.on = true
        let selected = try #require(ReviewSelection([item]).memoryChanges.first)
        #expect(selected.beforeID == original && selected.before == "旧版" && selected.after == "新版")
        dto.detail.memoryChange?.id = UUID()
        #expect(ReviewItem(dto) == nil)
        dto.detail.memoryChange = nil
        #expect(ReviewItem(dto)?.memoryChange?.before == "旧版")
    }

    @MainActor @Test(arguments: [true, false])
    func conflictingCallRepliesReloadTheQueueAndNeverReplayTheChoice(accept: Bool) async throws {
        let id = UUID()
        let current = PendingReview(call: CallDTO(id: id, kind: "manual", startedAt: .now, summary: ""),
            items: [CallItemDTO(id: UUID(), callId: id, itemGroup: "memory", title: "新しい教材を使う",
                                detail: CallItemDetail(memoryChange: .init(action: .update, id: UUID(), before: "前の教材を使う")))])
        let server = FinishServer(callID: id, finishReplies: [], applyReplies: [(409, #"{"error":"conflict"}"#)])
        let sample = try #require(SampleData.store())
        var api = sample.api
        let fallback = api.transport
        api.transport = { request in
            guard request.url?.path.hasPrefix("/v1/calls/") == true else { return try await fallback(request) }
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        store.pendingReviews = [current]
        let session = CallSession(reviewing: current, store: store)
        if accept {
            session.items[0].on = true
            #expect(!(await session.apply()))
        } else {
            await session.skipAll()
        }
        #expect(store.confirmations.calls.isEmpty && session.items.isEmpty && session.applyFailure == nil)
        #expect(!store.confirmations.context.isEmpty)
        #expect(await server.applyBodies.count == 1)
        #expect(await server.finishBodies.isEmpty)
    }

    @MainActor @Test(arguments: [true, false])
    func onlyAnApprovedSampleReplacementRemovesTheIndexedMemory(accept: Bool) async throws {
        let store = try #require(SampleData.store(scene: .firstPlan))
        await store.load()
        let item = try #require(store.confirmations.context.first { $0.replacement != nil })
        let old = try #require(item.replacement)
        #expect(item.statement == "端末にメモする" && item.question?.contains(old.before) == true)
        try store.memory.remember(changes: [.init(after: old.before)])
        let current = try await store.memories()
        #expect(current.map(\.id) == [old.id])
        #expect(try store.memory.all().first?.serverId == old.id)
        await store.reply(to: item, accept: accept)
        #expect(store.intake.failedReply == nil && !store.confirmations.context.contains(item))
        #expect(try await store.memories().map(\.body) == [accept ? item.statement : old.before])
        #expect(try store.memory.all().map(\.body) == (accept ? [] : [old.before]))
    }

    @MainActor @Test(arguments: [true, false])
    func aConflictFollowsTheOtherDevicesConfirmedAnswer(remoteAccepted: Bool) async throws {
        let sample = try #require(SampleData.store(scene: .firstPlan))
        var api = sample.api
        let fallback = api.transport
        api.transport = { request in
            let url = try #require(request.url)
            guard url.path.hasSuffix("/reply") else { return try await fallback(request) }
            var previous = request
            previous.httpBody = try APIClient.encoder.encode(ContextReplyInput(accept: remoteAccepted))
            _ = try await fallback(previous)
            let conflict = try #require(HTTPURLResponse(url: url, statusCode: 409, httpVersion: nil, headerFields: nil))
            return (Data(#"{"error":"conflict"}"#.utf8), conflict)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        let item = try #require(store.confirmations.context.first { $0.replacement != nil })
        let old = try #require(item.replacement?.before)
        try store.memory.remember(changes: [.init(after: old)])
        await store.reply(to: item, accept: !remoteAccepted)
        #expect(store.intake.failedReply == nil && !store.confirmations.context.contains(item))
        #expect(try store.memory.all().map(\.body) == (remoteAccepted ? [] : [old]))
        #expect(try await store.memories().map(\.body) == [remoteAccepted ? item.statement : old])
    }

    @Test func decodesLongAndShortMemoriesWithoutContextColumns() throws {
        let data = Data(#"""
        {"memories":[
          {"id":"\#(UUID())","kind":"long","body":"演習は金曜","expires_at":null},
          {"id":"\#(UUID())","kind":"short","body":"今週は実習","expires_at":"2026-12-23T00:00:00Z"},
          {"id":"\#(UUID())","kind":"long","body":"教材は新版","context_kind":null,"context":null}
        ]}
        """#.utf8)
        let rows = try APIClient.decoder.decode(MemoriesResponse.self, from: data).memories
        #expect(rows.map(\.body) == ["演習は金曜", "今週は実習", "教材は新版"])
        #expect(rows.allSatisfy { $0.contextLabel == nil && $0.context == nil })
        #expect(rows[1].expiresAt == Timestamp.parse("2026-12-23T00:00:00Z"))
    }

    @Test func showsShortLabelsAndKeepsOvernightTimesAndPlaceLabels() throws {
        let data = Data(#"""
        {"memories":[
          {"id":"\#(UUID())","kind":"long","body":"家では集中しにくい","context_kind":"place",
           "context":{"place":"home","stance":"avoid","load":"any"}},
          {"id":"\#(UUID())","kind":"long","body":"夜は重い作業が進む","context_kind":"time",
           "context":{"startMinute":1260,"endMinute":60,"weekdays":[2,4],"stance":"suits","load":"heavy"}},
          {"id":"\#(UUID())","kind":"long","body":"図を先に描く","context_kind":"way","context":null},
          {"id":"\#(UUID())","kind":"long","body":"ゼミは水曜3限","context_kind":"fact","context":null}
        ]}
        """#.utf8)
        let rows = try APIClient.decoder.decode(MemoriesResponse.self, from: data).memories
        #expect(rows.compactMap(\.contextLabel) == ["場所", "時間帯", "進め方", "事実"])
        #expect(rows[0].context == MemoryContextDTO(stance: "avoid", load: "any", place: "home"))
        #expect(rows[1].context == MemoryContextDTO(stance: "suits", load: "heavy", startMinute: 1260, endMinute: 60, weekdays: [2, 4]))
        #expect(rows[2].context == nil && rows[3].context == nil)
    }

    @MainActor @Test func reviewOnlyIndexesTheBodyOfASelectedChange() throws {
        let data = Data(#"""
        {"id":"\#(UUID())","call_id":"\#(UUID())","item_group":"memory","title":"夜のほうが重い作業が進む",
         "detail":{"lasting":true,"memoryChange":{"action":"update","id":"\#(UUID())","before":"午後は重い作業が進む",
           "contextKind":"time","context":{"startMinute":1140,"endMinute":1440,"weekdays":null,"stance":"suits","load":"heavy"}}}}
        """#.utf8)
        let item = try APIClient.decoder.decode(CallItemDTO.self, from: data)
        var review = try #require(ReviewItem(item))
        #expect(review.memoryChange?.contextKind == "time")
        #expect(review.memoryChange?.context?.endMinute == 1440)
        #expect(ReviewSelection([review]).ids.isEmpty)
        #expect(ReviewSelection([review]).memoryChanges.isEmpty)
        review.on = true
        let selected = ReviewSelection([review])
        #expect(selected.ids == [item.id])
        #expect(selected.memories.isEmpty)
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["午後は重い作業が進む"])
        try index.remember(changes: selected.memoryChanges)
        #expect(try index.all().map(\.body) == [item.title])
    }
}
