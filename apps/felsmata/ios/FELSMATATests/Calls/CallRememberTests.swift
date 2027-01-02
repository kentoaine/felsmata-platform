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
    @Test func receiptDistinguishesDecisionsAndOmitsDeselectedStart() async throws {
        try await CallRemember.$enabled.withValue(true) {
            let store = try #require(SampleData.store(scene: .firstPlan, demo: .decisions))
            await store.load()
            SampleCalls.decisions.present(in: store)
            let session = try #require(store.activeCall)
            let start = try #require(session.items.firstIndex { $0.section == .start })
            let title = session.items[start].title
            #expect(session.items[start].receiptAction == "開始時刻を変更")
            session.items[start].on = false
            #expect(await session.apply())

            let rows = session.reflected
            #expect(rows.count == 4)
            let added = try #require(rows.first { $0.decision?.intake == .adopt })
            let removed = try #require(rows.first { $0.decision?.intake == .drop })
            #expect(added.receiptAction == "タスクに追加")
            #expect(added.decision?.project == "夏の実習")
            #expect(removed.receiptAction == "候補から除外")
            let sameTask = rows.filter { $0.title == title }
            #expect(sameTask.map(\.receiptAction) == ["手順を変更"])
            #expect(sameTask.first?.decision?.steps == ["図を集める", "順番を決める"])
            #expect(rows.allSatisfy { $0.plannedStart == nil })
            #expect(rows.contains { $0.receiptAction == "計画を変更" && $0.note == "締切なし" })
        }
    }

    @Test func receiptNamesMemoryChangesAndPreservesRemovedValue() throws {
        let id = UUID()
        func item(_ change: MemoryChangeDTO) throws -> ReviewItem {
            let row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "memory", title: "変更後",
                                  detail: .init(memoryChange: change))
            return try #require(ReviewItem(row))
        }
        let added = try item(.init(action: .add))
        let changed = try item(.init(action: .update, id: id, before: "変更前"))
        let removed = try item(.init(action: .remove, id: id, before: "変更前"))
        #expect(added.receiptAction == "記憶を追加")
        #expect(changed.receiptAction == "記憶を変更" && changed.title == "変更後")
        #expect(removed.receiptAction == "記憶を削除" && removed.title == "変更前")
    }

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
