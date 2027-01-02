import Foundation
import Testing
@testable import FELSMATA

struct CallRememberTests {
    @Test func onlyMatchingUnambiguousReceiptsSurvive() {
        let call = UUID()
        let row = CallItemDTO(id: UUID(), callId: call, itemGroup: "task", title: "作業", detail: .init())
        var foreign = row
        foreign.callId = UUID()
        #expect(CallRemember.rows([foreign, row, row], callID: call) == [row])
        var decided = row
        decided.accepted = true
        #expect(CallRemember.rows([row, decided], callID: call).isEmpty)
        #expect(CallRemember.rows([row], callID: nil).isEmpty)
    }

    @Test func localCorrectionDoesNotEnterAccountSelection() throws {
        let row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "plan", title: "予定",
                              detail: .init(startAt: Timestamp.format(.now), oneOff: .init()))
        var item = try #require(ReviewItem(row))
        item.renameLocalBlock("変更後")
        #expect(ReviewSelection([item]).ids.isEmpty)
        #expect(ReviewSelection([item]).localBlocks.first?.name == "変更後")
        item.on = false
        #expect(ReviewSelection([item]).localBlocks.isEmpty)
    }
}

@MainActor
struct EnabledCallRememberTests {
    @Test func coldLaunchAndAccountSwitch() async throws {
        try await CallRemember.$enabled.withValue(true) {
            let sample = try #require(SampleData.store())
            await sample.load()
            let owner = try #require(sample.profile?.userId)
            let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" },
                                transport: { _ in throw URLError(.notConnectedToInternet) })
            let store = Store(api: api, database: try LocalDatabase(path: nil, owner: owner), sources: sample.sources)
            let record = TranscriptRecord(callId: UUID().uuidString, at: .now, text: "")
            let session = CallSession(resuming: record, store: store)
            #expect(store.profile == nil)
            #expect(session.reviewOwner == owner)
            #expect(session.reviewIsCurrent)
            await session.finish()
            #expect(session.phase == .review)
            #expect(session.finishFailure != nil)
            store.profile = sample.profile
            #expect(session.reviewIsCurrent)
            store.profile?.userId = UUID()
            #expect(!session.reviewIsCurrent)
            await session.finish()
            #expect(session.phase == .review)
            #expect(await session.apply() == false)
        }
    }

    @Test func closingKeepsSelectionPendingAndReceiptReadsSavedName() throws {
        try CallRemember.$enabled.withValue(true) {
            let store = try #require(SampleData.store())
            let call = CallDTO(id: UUID(), kind: "manual", startedAt: .now, summary: "")
            let row = CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: "予定",
                                  detail: .init(startAt: Timestamp.format(.now.addingTimeInterval(3600)), oneOff: .init()))
            let session = CallSession(reviewing: PendingReview(call: call, items: [row]), store: store)
            store.activeCall = session
            let item = try #require(session.items.first)
            var block = try #require(item.localBlock)
            block.name = "訂正後"
            store.lifeBlocks = [block]
            #expect(item.savedTitle(in: store.lifeBlocks) == "訂正後")
            store.closeCall(session)
            #expect(store.activeCall == nil)
            #expect(!session.hasApplied && !session.selectionLocked)
            #expect(session.items.count == 1)
        }
    }
}
