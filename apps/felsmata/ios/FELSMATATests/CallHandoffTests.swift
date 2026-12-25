import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct CallHandoffTests {
    let call = CallDTO(id: UUID(), kind: "morning", startedAt: .now, endedAt: .now, summary: "")
    let invitation = CallInvitation(["kind": "before_event"])

    var pending: PendingReview {
        let item = CallItemDTO(id: UUID(), callId: call.id, itemGroup: "task", title: "見出しを書く", detail: .init())
        return PendingReview(call: call, items: [item])
    }

    func store(for review: PendingReview) throws -> Store {
        let finished = CallFinishResponse(call: review.call, items: review.items)
        let response = String(decoding: try APIClient.encoder.encode(finished), as: UTF8.self)
        let list = PendingReviewsResponse(calls: [review])
        let server = FinishServer(callID: call.id, finishReplies: [(200, response)],
                                  pending: String(decoding: try APIClient.encoder.encode(list), as: UTF8.self))
        let sample = try #require(SampleData.store())
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { try await server.respond(to: $0) })
        return Store(api: api, database: sample.database, sources: sample.sources)
    }

    @Test func answeringLeavesThePreviousReviewInConfirmations() async throws {
        let review = pending
        let state = try store(for: review)
        await state.refreshCalls()
        let previous = try #require(state.confirmations.calls.first)
        state.activeCall = CallSession(reviewing: previous, store: state)
        let id = UUID()
        state.answerCall(invitation, id: id)
        #expect(state.activeCall?.owns(callKitID: id) == true)
        #expect(state.activeCall?.shortCall == .beforeEvent)
        #expect(state.confirmations.calls.flatMap(\.items).map(\.id) == review.items.map(\.id))
    }

    @Test func answeringReplacesAFailedCallButKeepsLiveAudioExclusive() async throws {
        let state = try store(for: pending)
        let previous = CallSession(kind: .morning, store: state)
        state.activeCall = previous
        await previous.start { false }
        try #require(previous.phase == .failed)
        let id = UUID()
        state.answerCall(invitation, id: id)
        #expect(state.activeCall?.owns(callKitID: id) == true)
        state.answerCall(invitation, id: UUID())
        #expect(state.activeCall?.owns(callKitID: id) == true)
        let talking = CallSession(sampleLines: [], notes: [], store: state)
        state.activeCall = talking
        state.answerCall(invitation, id: UUID())
        #expect(state.activeCall === talking)
    }

    @Test func aSummaryCompletingAfterAnswerCannotReplaceTheNewCall() async throws {
        let review = pending
        let state = try store(for: review)
        let record = TranscriptRecord(callId: call.id.uuidString, at: .now, text: "", conversationId: nil, noted: [])
        try state.database.save(record)
        let previous = CallSession(resuming: record, store: state)
        state.activeCall = previous
        let summary = Task { await previous.finish() }
        let id = UUID()
        state.answerCall(invitation, id: id)
        #expect(state.activeCall?.owns(callKitID: id) == true)
        await summary.value
        state.closeCall(previous)
        #expect(state.activeCall?.owns(callKitID: id) == true)
        #expect(previous.phase == .review)
        #expect(state.confirmations.calls.flatMap(\.items).map(\.id) == review.items.map(\.id))
        #expect(try state.database.transcripts(callIds: [call.id]).isEmpty)
    }
}
