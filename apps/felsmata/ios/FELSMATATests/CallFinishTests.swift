import Foundation
import Testing
@testable import FELSMATA

private actor FinishServer {
    private(set) var finishBodies: [Data] = []
    private(set) var applyBodies: [Data] = []
    private var finishReplies: [(status: Int, body: String)]
    private var applyReplies: [(status: Int, body: String)]
    private let calls: String
    private let pending: String

    init(callID: UUID, finishReplies: [(status: Int, body: String)], applyReplies: [(status: Int, body: String)] = [],
         pending: String = #"{"calls":[]}"#) {
        self.finishReplies = finishReplies
        self.applyReplies = applyReplies
        self.pending = pending
        calls = #"{"calls":[{"id":"\#(callID.uuidString.lowercased())","kind":"manual","started_at":"2026-12-08T00:19:15Z","ended_at":null,"summary":""}]}"#
    }

    func respond(to request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if ["/finish", "/apply", "/calls/pending"].contains(where: { path.hasSuffix($0) }) {
            #expect(request.url?.query == "supportsMemoryChanges=true&supportsMissedCalls=true&supportsEveningShifts=true")
        }
        var reply = (status: 200, body: calls)
        if path.hasSuffix("/calls/pending") {
            reply = (status: 200, body: pending)
        } else if path.hasSuffix("/finish") {
            finishBodies.append(request.httpBody ?? Data())
            reply = finishReplies.isEmpty ? (status: 500, body: "{}") : finishReplies.removeFirst()
        } else if path.hasSuffix("/apply") {
            applyBodies.append(request.httpBody ?? Data())
            reply = applyReplies.isEmpty ? (status: 500, body: "{}") : applyReplies.removeFirst()
        }
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil, headerFields: nil) else {
            throw APIClient.Failure.offline
        }
        return (Data(reply.body.utf8), response)
    }
}

private struct SentFinish: Decodable, Equatable {
    var conversationId: String?
    var noted: [NotedItem]
    var transcript: String
}

@MainActor
struct CallFinishTests {
    private let callID = UUID()
    private let itemID = "0f519a02-efaf-4c0e-be11-5fd1e894b178"

    private var found: String {
        let call = callID.uuidString.lowercased()
        return #"""
        {"call":{"id":"\#(call)","kind":"manual","started_at":"2026-12-08T00:19:15Z","ended_at":"2026-12-08T00:22:30Z","summary":"水理学は18時から"},
         "items":[{"id":"\#(itemID)","call_id":"\#(call)","item_group":"task","title":"水理学の課題を解く","detail":{"minutes":25},"accepted":null}],
         "transcript":""}
        """#
    }

    private func finished(_ items: [(id: String, group: String, title: String)], degradedReason: String? = nil) -> String {
        let call = callID.uuidString.lowercased()
        let rows = items.map {
            #"{"id":"\#($0.id)","call_id":"\#(call)","item_group":"\#($0.group)","title":"\#($0.title)","detail":{},"accepted":null}"#
        }
        let degraded = degradedReason.map { #","degraded":true,"degradedReason":"\#($0)""# } ?? ""
        return #"{"call":{"id":"\#(call)","kind":"manual","started_at":"2026-12-08T00:19:15Z","ended_at":null,"summary":""},"#
            + #""items":[\#(rows.joined(separator: ","))],"transcript":""\#(degraded)}"#
    }

    private func resumed(_ store: Store) -> CallSession {
        let record = TranscriptRecord(callId: callID.uuidString, at: .now, text: "本人: 水理学", conversationId: nil, noted: nil)
        return CallSession(resuming: record, store: store)
    }

    private func store(_ server: FinishServer) throws -> Store {
        let url = try #require(URL(string: "https://sample.invalid"))
        let api = APIClient(baseURL: url, accessToken: { "sample" }, transport: { try await server.respond(to: $0) })
        return Store(api: api, database: try LocalDatabase(path: nil),
                     sources: DeviceSources(healthMetrics: { _ in [] }, events: { _, _ in [] }, currentPlace: { nil }))
    }

    @Test func failedFinishKeepsTheReasonAndTheCallForRetry() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(502, #"{"error":"model_error"}"#), (200, found)])
        let store = try store(server)
        let record = TranscriptRecord(callId: callID.uuidString, at: .now, text: "本人: 水理学の課題を今日やる", conversationId: "conv_1",
                                      noted: [NotedItem(group: "task", title: "水理学の課題")])
        try store.database.save(record)
        let session = CallSession(resuming: record, store: store)

        await session.finish()
        #expect(session.phase == .review)
        #expect(session.finishFailure == "サーバー 502 model_error")
        #expect(session.items.isEmpty)
        #expect(session.noted == [NotedItem(group: "task", title: "水理学の課題")])
        #expect(store.unfinishedCalls.map(\.callId) == [callID.uuidString])

        await session.finish()
        #expect(session.finishFailure == nil)
        #expect(session.items.map(\.title) == ["水理学の課題を解く"])
        let sent = try await server.finishBodies.map { try JSONDecoder().decode(SentFinish.self, from: $0) }
        #expect(sent.count == 2)
        #expect(sent.first == sent.last)
        #expect(sent.first?.conversationId == "conv_1")
    }

    @Test func hangUpSendsTheTranscriptEvenWithoutConversationIdOrNotedItems() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(200, found)])
        let store = try store(server)
        let session = CallSession.sample("short", store: store)

        await session.hangUp()
        let body = try #require(await server.finishBodies.first)
        let sent = try JSONDecoder().decode(SentFinish.self, from: body)
        #expect(sent.conversationId == nil)
        #expect(sent.transcript == "キャラクター: テストさん、どないしたん？\n本人: 一旦タスクを整理したい")
        #expect(session.finishFailure == nil)
        #expect(session.degradedNote == nil)
        #expect(session.items.map(\.title) == ["水理学の課題を解く"])
    }

    @Test func degradedFinishWithItemsShowsTheReasonInReview() async throws {
        let reply = finished([(id: itemID, group: "task", title: "水理学の課題")], degradedReason: "model_error")
        let server = FinishServer(callID: callID, finishReplies: [(200, reply)])
        let session = resumed(try store(server))

        await session.finish()
        #expect(session.phase == .review)
        #expect(session.finishFailure == nil)
        #expect(session.degradedNote == "まとめ未完了 model_error")
        #expect(session.items.map(\.title) == ["水理学の課題"])
    }

    @Test func degradedFinishWithoutItemsIsShownAsUnsaved() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(200, finished([], degradedReason: "model_error"))])
        let session = resumed(try store(server))

        await session.finish()
        #expect(session.phase == .review)
        #expect(session.finishFailure == "まとめ未完了 model_error")
        #expect(session.items.isEmpty)
    }

    @Test func hangUpThatCannotReachTheServerLeavesTheCallOnTheDevice() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(502, #"{"error":"database_error"}"#)])
        let store = try store(server)
        let session = CallSession.sample("short", store: store)
        let id = try #require(session.callID)

        await session.hangUp()
        #expect(session.phase == .review)
        #expect(session.finishFailure == "サーバー 502 database_error")
        let saved = try #require(try store.database.transcripts(callIds: [id]).first)
        #expect(saved.text.contains("一旦タスクを整理したい"))
        #expect(saved.noted?.count == 3)
    }

    @Test func applySendsLowercaseIDsAndClearsTheServerErrorAfterRetry() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(200, found)], applyReplies: [
            (502, #"{"error":"database_error"}"#), (200, #"{"applied":1}"#)
        ])
        let store = try store(server)
        let record = TranscriptRecord(callId: callID.uuidString, at: .now, text: "本人: 水理学", conversationId: nil, noted: nil)
        let session = CallSession(resuming: record, store: store)
        await session.finish()

        let first = await session.apply()
        #expect(!first)
        #expect(session.applyFailure == "サーバー 502 database_error")
        let retried = await session.apply()
        #expect(retried)
        #expect(session.applyFailure == nil)
        #expect(session.decomposeFailedCount == 0)
        let repeated = await session.apply()
        #expect(!repeated)
        let requests = try await server.applyBodies.map { try JSONDecoder().decode([String: [String]].self, from: $0) }
        #expect(requests == Array(repeating: ["acceptedIds": [itemID]], count: 2))
        #expect(await server.finishBodies.count == 1)
    }

    @Test func appliedTasksThatCouldNotBeDecomposedAreCountedWithoutReapplying() async throws {
        let items = [(id: itemID, group: "task", title: "水理学の課題を解く"),
                     (id: UUID().uuidString, group: "task", title: "英語のスライド")]
        let reply = #"{"applied":2,"decomposed":0,"decomposeFailed":["\#(UUID().uuidString)","\#(UUID().uuidString)"]}"#
        let server = FinishServer(callID: callID, finishReplies: [(200, finished(items))], applyReplies: [(200, reply)])
        let session = resumed(try store(server))
        await session.finish()

        #expect(await session.apply())
        #expect(session.decomposeFailedCount == 2)
        #expect(session.applyFailure == nil)
        let repeated = await session.apply()
        #expect(!repeated)
        #expect(session.decomposeFailedCount == 2)
        #expect(await server.applyBodies.count == 1)
    }

    @Test func timeAcceptedInTheCallIsKeptOnTheDeviceOnce() async throws {
        let context = UUID()
        let reply = #"{"applied":1,"contextId":"\#(context.uuidString.lowercased())","# +
            #""structured":{"weekdays":[3,5],"startMinute":1080,"endMinute":1260}}"#
        let server = FinishServer(callID: callID, finishReplies: [
            (200, finished([(id: itemID, group: "plan", title: "この時間を空ける")])),
        ], applyReplies: [(200, reply)])
        let store = try store(server)
        let session = resumed(store)
        await session.finish()

        #expect(await session.apply())
        let placed = store.lifeBlocks.filter { $0.id == context }
        #expect(placed.map(\.schedule) == [.weekly(weekdays: [3, 5], startMinute: 1080, endMinute: 1260)])
        let repeated = await session.apply()
        #expect(!repeated && store.lifeBlocks.count { $0.id == context } == 1)
    }

    @Test func changedItemsReloadTheReviewFromTheServer() async throws {
        let otherID = "5d0c3c8e-6f0a-4b47-9d0e-2b1f4c6a7e10"
        let server = FinishServer(callID: callID, finishReplies: [
            (200, finished([(id: itemID, group: "task", title: "水理学の課題を解く")])),
            (200, finished([(id: otherID, group: "task", title: "英語のスライド")]))
        ], applyReplies: [(409, #"{"error":"call_items_changed"}"#)])
        let session = resumed(try store(server))
        await session.finish()

        let applied = await session.apply()
        #expect(!applied)
        #expect(session.applyFailure == "サーバー 409 call_items_changed")
        #expect(session.phase == .review)
        #expect(session.items.map { $0.id.uuidString.lowercased() } == [otherID])
        #expect(await server.finishBodies.count == 2)
    }

    @Test(arguments: [0, 1])
    func appliedCountBelowTheSelectionKeepsTheCallInReview(count: Int) async throws {
        let otherID = "5d0c3c8e-6f0a-4b47-9d0e-2b1f4c6a7e10"
        let items = [(id: itemID, group: "task", title: "水理学の課題を解く"), (id: otherID, group: "task", title: "英語のスライド")]
        let server = FinishServer(callID: callID, finishReplies: [(200, finished(items))], applyReplies: [(200, #"{"applied":\#(count)}"#)])
        let store = try store(server)
        let session = resumed(store)
        store.activeCall = session
        store.tab = .call
        await session.finish()

        let applied = await session.apply()
        #expect(!applied)
        #expect(session.applyFailure == "選んだ2件のうち\(count)件だけ反映されました")
        #expect(session.phase == .review)
        #expect(session.items.filter(\.on).map { $0.id.uuidString.lowercased() } == [itemID, otherID])
        #expect(store.activeCall === session)
        #expect(store.tab == .call)
    }

    @Test func memoryIsRememberedOnlyAfterTheServerApplies() async throws {
        let title = "夜は二十三時までに作業を切り上げたい"
        let server = FinishServer(callID: callID, finishReplies: [(200, finished([(id: itemID, group: "memory", title: title)]))], applyReplies: [
            (502, #"{"error":"database_error"}"#), (200, #"{"applied":1}"#)
        ])
        let store = try store(server)
        let session = resumed(store)
        await session.finish()

        let failed = await session.apply()
        #expect(!failed)
        #expect(try store.memory.all().isEmpty)
        let retried = await session.apply()
        #expect(retried)
        #expect(try store.memory.all().map(\.body) == [title])
    }

    @Test func discardRemovesTheCallFromTheDevice() async throws {
        let server = FinishServer(callID: callID, finishReplies: [])
        let store = try store(server)
        let record = TranscriptRecord(callId: callID.uuidString, at: .now, text: "本人: 水理学", conversationId: nil, noted: nil)
        try store.database.save(record)
        await store.refreshCalls()
        #expect(store.unfinishedCalls.count == 1)

        await CallSession(resuming: record, store: store).discard()
        #expect(store.unfinishedCalls.isEmpty)
    }

    @Test func transcriptsSavedBeforeTheNewColumnsStillLoad() throws {
        let database = try LocalDatabase(path: nil)
        try database.queue.write { db in
            try db.execute(sql: "insert into transcript (callId, at, text) values (?, ?, ?)", arguments: [callID.uuidString, Date.now, "本人: 水理学"])
        }
        let loaded = try #require(try database.transcripts(callIds: [callID]).first)
        #expect(loaded.conversationId == nil)
        #expect(loaded.noted == nil)
    }

    @Test func hangUpDoesNotKeepTheSpokenLinesAsMemory() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(200, found)])
        let store = try store(server)
        let session = CallSession.sample("short", store: store)

        await session.hangUp()
        #expect(try store.memory.all().isEmpty)
    }

    @Test func finishedCallRemovesTheTranscriptFromTheDevice() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(200, found)])
        let store = try store(server)
        let session = CallSession.sample("short", store: store)
        let id = try #require(session.callID)

        await session.hangUp()
        #expect(session.items.map(\.title) == ["水理学の課題を解く"])
        #expect(try store.database.transcripts(callIds: [id]).isEmpty)
    }

    @Test func degradedFinishKeepsTheTranscriptForRetry() async throws {
        let reply = finished([(id: itemID, group: "task", title: "水理学の課題")], degradedReason: "model_error")
        let server = FinishServer(callID: callID, finishReplies: [(200, reply)])
        let store = try store(server)
        let session = CallSession.sample("short", store: store)
        let id = try #require(session.callID)

        await session.hangUp()
        #expect(try store.database.transcripts(callIds: [id]).count == 1)
    }

    @Test func transcriptsOlderThanTheRetentionAreRemoved() async throws {
        let server = FinishServer(callID: callID, finishReplies: [])
        let store = try store(server)
        let now = Date.now
        let old = TranscriptRecord(callId: callID.uuidString, at: now.addingTimeInterval(-Store.transcriptRetention - 60), text: "本人: 水理学",
                                   conversationId: nil, noted: nil)
        try store.database.save(old)

        await store.refreshCalls(now: now)
        #expect(try store.database.transcripts(callIds: [callID]).isEmpty)
        #expect(store.unfinishedCalls.isEmpty)
    }

    @Test func itemsLeftUncheckedCanBeReviewedAndAppliedLater() async throws {
        let call = callID.uuidString.lowercased()
        let pending = #"{"calls":[{"call":{"id":"\#(call)","kind":"evening","started_at":"2026-12-08T00:19:15Z","ended_at":"2026-12-08T00:22:30Z","summary":""},"#
            + #""items":[{"id":"\#(itemID)","call_id":"\#(call)","item_group":"plan","title":"英語のスライドを19時から","#
            + #""detail":{"startAt":"2026-12-09T19:00:00+09:00","dueAt":"2026-12-10T18:00:00+09:00","taskId":"8b0a8e43-5b2f-4f7e-9a51-0d6f0d1c2a11"},"accepted":null},"#
            + #"{"id":"\#(UUID())","call_id":"\#(call)","item_group":"plan","title":"図版を作る","detail":{"dueAt":"2026-12-10T18:00:00+09:00"},"accepted":null}]}]}"#
        let server = FinishServer(callID: callID, finishReplies: [], applyReplies: [(200, #"{"applied":1,"decomposed":0}"#)], pending: pending)
        let store = try store(server)

        await store.refreshCalls()
        let waiting = try #require(store.pendingReviews.first)
        store.resumeReview(waiting)
        let session = try #require(store.activeCall)
        #expect(session.phase == .review)
        #expect(session.items.map(\.title) == ["英語のスライドを19時から", "図版を作る"])
        #expect(session.items.first?.note.hasPrefix("▶") == true)
        #expect(session.items.first?.note.contains("締切") == true)
        #expect(session.items.last?.canApply == false)
        #expect(session.requiresPhoneReview)
        #expect(!(await session.apply(fromWatch: true)))
        #expect(await server.applyBodies.isEmpty)

        #expect(await session.apply())
        let requests = try await server.applyBodies.map { try JSONDecoder().decode([String: [String]].self, from: $0) }
        #expect(requests == [["acceptedIds": [itemID]]])
    }

    @Test(arguments: [(true, true), (true, false), (false, true), (false, false)])
    func mixedReviewSendsOnlyServerIDsAndWaitsForSuccessBeforeSavingLocalBlocks(acceptRest: Bool, acceptPlacement: Bool) async throws {
        let placementID = UUID()
        let start = Timestamp.format(.now.addingTimeInterval(3600))
        let reply = #"""
        {"call":{"id":"\#(callID)","kind":"morning","started_at":"\#(start)","ended_at":"\#(start)","summary":""},
         "items":[{"id":"\#(itemID)","call_id":"\#(callID)","item_group":"plan","title":"見直し","detail":{}},
                  {"id":"\#(callID)","call_id":"\#(callID)","item_group":"plan","title":"休息","detail":{"startAt":"\#(start)","restMinutes":60}},
                  {"id":"\#(placementID)","call_id":"\#(callID)","item_group":"memory","title":"作業を置かない",
                   "detail":{"placementRule":{"kind":"before","minutes":30,"weekdays":null,"startMinute":null,"endMinute":null}}}]}
        """#
        let server = FinishServer(callID: callID, finishReplies: [(200, reply)], applyReplies: [
            (502, #"{"error":"database_error"}"#), (200, #"{"applied":1}"#)
        ])
        let store = try store(server)
        let session = resumed(store)
        await session.finish()
        let request = try #require(await server.finishBodies.first)
        let body = try #require(JSONSerialization.jsonObject(with: request) as? [String: Any])
        #expect(body["supportsLocalPlans"] as? Bool == true)
        #expect(body["supportsPlacementRules"] as? Bool == true)
        #expect(body["supportsOneOffPlans"] as? Bool == true)
        try #require(session.items.map(\.on) == [true, false, false])
        session.items[1].on = acceptRest
        session.items[2].on = acceptPlacement
        #expect(!(await session.apply()))
        #expect(try store.database.lifeBlocks().isEmpty)
        #expect(await session.apply())
        let expectedIDs = [acceptRest ? callID : nil, acceptPlacement ? placementID : nil].compactMap { $0 }
        #expect(try store.database.lifeBlocks().map(\.id) == expectedIDs)
        let requests = try await server.applyBodies.map { try JSONDecoder().decode([String: [String]].self, from: $0) }
        #expect(requests == Array(repeating: ["acceptedIds": [itemID]], count: 2))
    }

    @Test func skippingSendsAnEmptySelection() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(200, found)], applyReplies: [(200, #"{"applied":0,"decomposed":0}"#)])
        let session = resumed(try store(server))
        await session.finish()

        await session.skipAll()
        let requests = try await server.applyBodies.map { try JSONDecoder().decode([String: [String]].self, from: $0) }
        #expect(requests == [["acceptedIds": []]])
    }
}
