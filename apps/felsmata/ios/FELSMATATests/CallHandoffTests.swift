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

    func store(for review: PendingReview, returning serverItems: [CallItemDTO]? = nil,
               duringSummary: @escaping @MainActor @Sendable () async throws -> Void = {}) throws -> Store {
        let finished = CallFinishResponse(call: review.call, items: review.items)
        let response = String(decoding: try APIClient.encoder.encode(finished), as: UTF8.self)
        let visible = serverItems ?? review.items
        let list = PendingReviewsResponse(calls: visible.isEmpty ? [] : [.init(call: review.call, items: visible)])
        let server = FinishServer(callID: call.id, finishReplies: [(200, response)], applyReplies: [(200, #"{"applied":0}"#)],
                                  pending: String(decoding: try APIClient.encoder.encode(list), as: UTF8.self))
        let sample = try #require(SampleData.store())
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { request in
            if request.url?.path.hasSuffix("/finish") == true { try await duringSummary() }
            return try await server.respond(to: request)
        })
        return Store(api: api, database: sample.database, sources: sample.sources)
    }

    @Test(arguments: [false, true])
    func aShortCallClosesBeforeItsSummaryAndKeepsDeviceOnlyItems(withServerItem: Bool) async throws {
        let remote = withServerItem ? pending.items : []
        let local = CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: "準備",
                                detail: .init(startAt: Timestamp.format(Date.now.addingTimeInterval(3600)), oneOff: .init()))
        let review = PendingReview(call: call, items: remote + [local])
        weak var observed: Store?
        var closedWhileWaiting = false
        let state = try store(for: review, returning: remote) {
            closedWhileWaiting = observed != nil && observed?.activeCall == nil
        }
        observed = state
        let session = CallSession(sampleLines: [], notes: [.init(group: "plan", title: "準備")], store: state, invitation: invitation)
        session.prepareCall(.init(callId: call.id, conversationToken: "sample", variables: [:]))
        state.activeCall = session
        await session.hangUp()
        #expect(closedWhileWaiting)
        #expect(state.activeCall == nil)
        #expect(state.confirmations.calls.flatMap(\.items).map(\.id) == review.items.map(\.id))
        let reopened = Store(api: state.api, database: state.database, sources: state.sources)
        await reopened.refreshCalls()
        let waiting = try #require(reopened.confirmations.calls.first)
        #expect(waiting.items.map(\.id) == review.items.map(\.id))
        let choice = CallSession(reviewing: waiting, store: reopened)
        #expect(choice.items.last?.localBlock?.id == local.id)
        if !withServerItem {
            await choice.skipAll()
            await reopened.refreshCalls()
            #expect(reopened.confirmations.calls.isEmpty)
        }
    }

    @Test func aShortCallCanCloseWhileConnecting() async throws {
        let state = try store(for: pending)
        let session = CallSession(kind: .checkin, store: state, invitation: invitation)
        state.activeCall = session
        await session.hangUp()
        #expect(state.activeCall == nil)
    }

    @Test func refreshingDuringAShortSummaryDoesNotOfferAnotherSend() async throws {
        let review = pending
        weak var observed: Store?
        let state = try store(for: review) {
            let store = try #require(observed)
            await store.refreshCalls()
            #expect(store.confirmations.unsent.isEmpty)
        }
        observed = state
        let session = CallSession(sampleLines: [], notes: [.init(group: "task", title: "見出し")], store: state, invitation: invitation)
        session.prepareCall(.init(callId: call.id, conversationToken: "sample", variables: [:]))
        state.activeCall = session
        await session.hangUp()
        #expect(state.confirmations.calls.flatMap(\.items).map(\.id) == review.items.map(\.id))
    }

    private var oneOff: CallItemDTO {
        CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: "準備",
                    detail: .init(startAt: Timestamp.format(Date.now.addingTimeInterval(3600)), oneOff: .init()))
    }

    @Test(arguments: [false, true])
    func erasingLocalRecordsForgetsOnlyLocalCallItems(evenWhileSummarizing: Bool) async throws {
        let remote = pending.items
        let review = PendingReview(call: call, items: remote + [oneOff])
        weak var observed: Store?
        let state = try store(for: review, returning: remote) {
            if evenWhileSummarizing { try #require(observed).eraseLocalRecords() }
        }
        observed = state
        let note = NotedItem(group: "plan", title: "図の案", candidateId: UUID())
        let session = CallSession(sampleLines: [], notes: [note], store: state, invitation: invitation)
        session.prepareCall(.init(callId: call.id, conversationToken: "sample", variables: [:]))
        state.activeCall = session
        await session.hangUp()
        if !evenWhileSummarizing {
            #expect(state.confirmations.agreements.first?.titles == ["図の案"])
            #expect(state.confirmations.calls.first?.items.count == 2)
            try state.eraseLocalRecords()
            #expect(state.confirmations.calls.flatMap(\.items).map(\.id) == remote.map(\.id))
        }
        #expect(state.confirmations.agreements.isEmpty)
        let reopened = Store(api: state.api, database: state.database, sources: state.sources)
        await reopened.refreshCalls()
        #expect(reopened.confirmations.agreements.isEmpty)
        #expect(reopened.confirmations.calls.flatMap(\.items).map(\.id) == remote.map(\.id))
    }

    @Test func localCallItemsExpireEvenWhenPendingCallsCannotBeFetched() async throws {
        let review = PendingReview(call: call, items: [oneOff])
        let state = try store(for: review, returning: [])
        let session = CallSession(sampleLines: [], notes: [.init(group: "plan", title: "準備")], store: state, invitation: invitation)
        session.prepareCall(.init(callId: call.id, conversationToken: "sample", variables: [:]))
        await session.hangUp()
        let api = APIClient(baseURL: state.api.baseURL, accessToken: { "sample" }, transport: { _ in throw APIClient.Failure.offline })
        let offline = Store(api: api, database: state.database, sources: state.sources)
        await offline.refreshCalls()
        #expect(offline.confirmations.calls.first?.items.map(\.id) == review.items.map(\.id))
        await offline.refreshCalls(now: .now.addingTimeInterval(48 * 3600 + 1))
        #expect(offline.confirmations.calls.isEmpty)
    }

    @Test func answeringAReportedCallDuringFocusLeavesTheTimerRunning() async throws {
        let state = try #require(SampleData.store(scene: .firstPlan))
        await state.load()
        let piece = try #require(state.nowCard.piece)
        state.startNow(piece, at: state.sources.now())
        defer { state.handleFocus(.stop) }
        let id = UUID()
        CallKitService.reportIncoming(["kind": "before_event"]) { invitation, _ in
            state.answerCall(invitation, id: id)
        }
        #expect(state.activeCall?.owns(callKitID: id) == true)
        #expect(state.focus == piece.target)
    }

    @Test func anUnsentShortSummaryRemainsAvailableWhileOffline() async throws {
        let sample = try #require(SampleData.store())
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { _ in throw APIClient.Failure.offline })
        let state = Store(api: api, database: sample.database, sources: sample.sources)
        let session = CallSession(sampleLines: [], notes: [.init(group: "task", title: "見出し")], store: state, invitation: invitation)
        state.activeCall = session
        await session.hangUp()
        #expect(state.activeCall == nil)
        #expect(state.confirmations.unsent.first?.callId == session.callID?.uuidString)
        await session.discard()
        #expect(state.confirmations.unsent.isEmpty)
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
