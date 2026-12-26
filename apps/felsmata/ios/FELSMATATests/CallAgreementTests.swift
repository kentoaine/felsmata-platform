import Foundation
import GRDB
import Testing
@testable import FELSMATA

@MainActor
struct CallAgreementTests {
    private let callID = UUID()
    private let candidate = UUID()
    private let reviewed = UUID()
    private let task = UUID()
    private let marker = String(repeating: "a", count: 64)

    private struct Finish: Decodable {
        var callBrainToken: String?
        var noted: [NotedItem]
    }

    private var response: CallStartResponse {
        .init(callId: callID, conversationToken: "sample", variables: ["verified_plan_summary": "今日は3件。残りは1件。明日は表から。"],
              callBrainToken: marker)
    }

    private var checked: String {
        """
        {"call":{"id":"\(callID)","kind":"evening","started_at":"2026-12-08T00:19:15Z","ended_at":"2026-12-08T00:22:30Z","summary":""},
         "items":[{"id":"\(reviewed)","call_id":"\(callID)","item_group":"plan","title":"表を整える",
           "detail":{"candidateId":"\(candidate)","taskId":"\(task)","startAt":"2026-12-09T00:30:00Z"}}],"transcript":""}
        """
    }

    private func session(server: FinishServer, database: LocalDatabase? = nil) throws -> CallSession {
        let sample = try #require(SampleData.store())
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { try await server.respond(to: $0) })
        let store = Store(api: api, database: database ?? sample.database, sources: sample.sources)
        let session = CallSession(sampleLines: [], notes: [], store: store, kind: .evening)
        session.prepareCall(response)
        return session
    }

    private func note(_ id: UUID, title: String = "通話中の案") throws -> Data {
        try JSONEncoder().encode(["group": "plan", "title": title, "start": "2026-12-25 23:00",
                                  "due": "2026-12-28", "candidateId": id.uuidString])
    }

    @Test func onlyCustomExtraBodyContainsThePerCallMarker() throws {
        let call = try session(server: FinishServer(callID: callID, finishReplies: []))
        var start = response
        start.variables["call_token"] = marker
        start.variables["callBrainToken"] = marker
        start.variables["other"] = "value \(marker)"
        let config = call.configuration(response: start, started: .now)
        #expect(config.customLlmExtraBody == ["call_token": marker])
        #expect(config.dynamicVariables == response.variables)
        #expect(call.eveningSummary == response.variables["verified_plan_summary"])
        start.callBrainToken = nil
        start.variables = response.variables
        let old = call.configuration(response: start, started: .now)
        #expect(old.customLlmExtraBody == nil)
        #expect(old.dynamicVariables == response.variables)
    }

    @Test func aRetryKeepsTheMarkerInMemoryUntilSuccessThenYesAppliesOnlyTheReviewedID() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(503, "{}"), (200, checked)],
                                  applyReplies: [(200, #"{"applied":1}"#)])
        let call = try session(server: server)
        let reply = try call.handleTool(name: "note_item", parameters: note(candidate))
        #expect(!reply.isError)
        #expect(call.noted == [NotedItem(group: "plan", title: "通話中の案", candidateId: candidate)])
        #expect(call.items.isEmpty)
        await call.hangUp()
        #expect(call.hasPendingCallBrain && call.finishFailure != nil)
        let saved = try #require(try call.store.database.transcripts(callIds: [callID]).first)
        let local = String(decoding: try APIClient.encoder.encode(saved), as: UTF8.self)
        #expect(!local.contains(marker) && !local.contains("callBrainToken"))
        #expect(!CallSession(resuming: saved, store: call.store).hasPendingCallBrain)
        await call.finish()
        #expect(!call.hasPendingCallBrain && call.finishFailure == nil)
        #expect(call.store.confirmations.agreements.isEmpty)
        let bodies = await server.finishBodies
        #expect(bodies.count == 2)
        for data in bodies {
            let sent = try APIClient.decoder.decode(Finish.self, from: data)
            #expect(sent.callBrainToken == marker)
            #expect(sent.noted.count == 1 && sent.noted.first?.candidateId == candidate)
            #expect(sent.noted.first?.startAt == nil && sent.noted.first?.dueAt == nil)
        }
        let proposal = try #require(call.items.first)
        #expect(proposal.candidateID == candidate && proposal.title == "表を整える")
        #expect(proposal.plannedStart == Timestamp.parse("2026-12-09T00:30:00Z"))
        #expect(ReviewSelection(call.items).ids == [reviewed])
        #expect(await call.apply())
        let accepted = try #require(await server.applyBodies.first)
        let fields = try APIClient.decoder.decode([String: [UUID]].self, from: accepted)
        #expect(fields == ["acceptedIds": [reviewed]])
    }

    @Test func reopenedDatabaseRestoresTheMarkerOnlyForTheUnfinishedCall() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).sqlite")
        defer { try? FileManager.default.removeItem(at: file) }
        let server = FinishServer(callID: callID, finishReplies: [(503, "{}"), (503, "{}"), (503, "{}"), (200, checked)])
        let call = try session(server: server, database: LocalDatabase(path: file.path))
        #expect(try !call.handleTool(name: "note_item", parameters: note(candidate)).isError)
        await call.hangUp()
        try call.store.database.queue.close()

        let reopened = try LocalDatabase(path: file.path)
        let store = Store(api: call.store.api, database: reopened, sources: call.store.sources)
        await store.refreshCalls()
        let saved = try #require(store.unfinishedCalls.first)
        let another = Store(api: store.api, database: try LocalDatabase(path: nil), sources: store.sources)
        await CallSession(resuming: saved, store: another).finish()
        let unrelated = TranscriptRecord(callId: UUID().uuidString, at: .now, text: "", conversationId: nil)
        try reopened.save(unrelated)
        await CallSession(resuming: unrelated, store: store).finish()

        let resumed = CallSession(resuming: saved, store: store)
        await resumed.finish()
        let sent = try await server.finishBodies.map { try APIClient.decoder.decode(Finish.self, from: $0) }
        try #require(sent.count == 4)
        #expect(sent[1].callBrainToken == nil && sent[2].callBrainToken == nil)
        #expect(sent[3].callBrainToken == marker && sent[3].noted.first?.candidateId == candidate)
        #expect(resumed.items.map(\.id) == [reviewed] && !resumed.hasPendingCallBrain)
        #expect(try reopened.callBrainToken(for: saved.callId) == nil)
        #expect(try reopened.transcripts().map(\.callId) == [unrelated.callId])
        try reopened.queue.close()
    }

    @Test func upgradingAnUnfinishedCallPreservesItsNotesWithoutAddingAMarker() throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).sqlite")
        defer { try? FileManager.default.removeItem(at: file) }
        let prior = try DatabaseQueue(path: file.path)
        try LocalDatabase.migrator.migrate(prior, upTo: "localCallReview")
        let note = NotedItem(group: "plan", title: "案", candidateId: candidate)
        let record = TranscriptRecord(callId: callID.uuidString, at: .now, text: "", conversationId: nil, noted: [note])
        try prior.write { db in try record.save(db) }
        try prior.close()

        let upgraded = try LocalDatabase(path: file.path)
        #expect(try upgraded.transcripts().first?.noted == [note])
        #expect(try upgraded.callBrainToken(for: record.callId) == nil)
        try upgraded.queue.close()
    }

    @Test(arguments: [false, true])
    func clearingOrExpiringUnfinishedCallsAlsoRemovesTheirMarkers(erase: Bool) async throws {
        let call = try session(server: FinishServer(callID: callID, finishReplies: [(503, "{}")]))
        #expect(try !call.handleTool(name: "note_item", parameters: note(candidate)).isError)
        await call.hangUp()
        let database = call.store.database
        let record = try #require(try database.transcripts().first)
        let expiry = record.at.addingTimeInterval(Store.transcriptRetention)
        await call.store.refreshCalls(now: expiry.addingTimeInterval(-1))
        #expect(try database.callBrainToken(for: record.callId) != nil)
        if erase { try database.eraseAll() }
        else { await call.store.refreshCalls(now: expiry.addingTimeInterval(1)) }
        #expect(try database.callBrainToken(for: record.callId) == nil)
    }

    @Test(arguments: [false, true])
    func anUnfinishedSummaryKeepsTheMarkerForRetryAndDiscardForgetsIt(saveFails: Bool) async throws {
        let unfinished = """
        {"call":{"id":"\(callID)","kind":"evening","started_at":"2026-12-08T00:19:15Z","ended_at":null,"summary":""},
         "items":[],"degraded":true,"degradedReason":"model_error"}
        """
        let server = FinishServer(callID: callID, finishReplies: [(200, unfinished), (503, "{}")])
        let call = try session(server: server)
        if saveFails {
            try await call.store.database.queue.write { db in
                try db.execute(sql: """
                CREATE TRIGGER rejectMarker BEFORE UPDATE OF callBrainToken ON transcript
                BEGIN SELECT RAISE(ABORT, 'rejected'); END
                """)
            }
        }
        #expect(try !call.handleTool(name: "note_item", parameters: note(candidate)).isError)
        await call.hangUp()
        #expect(try call.store.database.transcripts().isEmpty == saveFails)
        await call.finish()
        let body = try #require(await server.finishBodies.last)
        #expect(try APIClient.decoder.decode(Finish.self, from: body).callBrainToken == marker)
        await call.discard()
        #expect(!call.hasPendingCallBrain)
        #expect(try call.store.database.callBrainToken(for: callID.uuidString) == nil)
        #expect(try call.store.database.transcripts().isEmpty)
    }

    @Test func unverifiedSpeechDoesNotCreateAProposalAndTheSameIDIsOnlyNotedOnce() async throws {
        let server = FinishServer(callID: callID, finishReplies: [(200, """
        {"call":{"id":"\(callID)","kind":"evening","started_at":"2026-12-08T00:19:15Z","ended_at":"2026-12-08T00:22:30Z","summary":""},
         "items":[],"transcript":""}
        """)])
        let call = try session(server: server)
        let second = UUID()
        for data in try [note(candidate), note(candidate, title: "同じ案"), note(second)] {
            #expect(!call.handleTool(name: "note_item", parameters: data).isError)
        }
        #expect(call.noted.compactMap(\.candidateId) == [candidate, second])
        await call.hangUp()
        #expect(call.items.isEmpty && call.finishFailure == nil)
        #expect(call.store.confirmations.agreements.first?.titles.count == 2)
        await call.store.refreshCalls(now: Date.now.addingTimeInterval(Store.transcriptRetention + 1))
        #expect(call.store.confirmations.agreements.isEmpty)
        #expect(await server.applyBodies.isEmpty)
    }

    @Test func anInvalidIDOrWrongCallCannotBecomeACheckedPlan() throws {
        let call = try session(server: FinishServer(callID: callID, finishReplies: []))
        for (kind, id) in [("plan", "bad"), ("memory", candidate.uuidString)] {
            let params = try JSONEncoder().encode(["group": kind, "title": "表", "candidateId": id])
            #expect(call.handleTool(name: "note_item", parameters: params).isError)
        }
        #expect(call.noted.isEmpty)
        let body = try APIClient.decoder.decode(CallFinishResponse.self, from: Data(checked.utf8))
        var row = try #require(body.items.first)
        row.callId = UUID()
        #expect(call.store.reviewItems([row], for: body.call).isEmpty)
        row.callId = body.call.id
        row.detail.taskId = nil
        #expect(call.store.reviewItems([row], for: body.call).isEmpty)
        row.detail.taskId = task
        row.detail.startAt = nil
        row.detail.dueAt = "2026-12-10T00:00:00Z"
        let deadline = try #require(call.store.reviewItems([row], for: body.call).first)
        #expect(deadline.candidateID == candidate && deadline.note.contains("締切"))
    }
}
