import Foundation
import Testing
@testable import FELSMATA

struct CallActionProgressTests {
    private let callID = UUID()

    @Test func progressApprovalIsSeparateFromCompletionAndPlans() throws {
        var row = CallItemDTO(id: UUID(), callId: callID, itemGroup: "plan", title: "発表",
            detail: CallItemDetail(taskId: UUID(), actionProgress: CallActionProgressDTO(
                actionId: UUID(), actionTitle: "原稿を書く", previous: 25, percent: 50)))
        var item = try #require(ReviewItem(row))
        #expect(item.title == "発表" && item.note == "原稿を書く・半分できた（50%）")
        #expect(item.on && item.isProgress && !item.isRest)
        let selected = ReviewSelection([item])
        #expect(selected.ids == [row.id] && selected.latestPlannedStart == nil)
        #expect(selected.memories.isEmpty && selected.rules.isEmpty && selected.localBlocks.isEmpty)
        item.on = false
        #expect(ReviewSelection([item]).ids.isEmpty)
        row.detail.startAt = "2026-12-08T01:00:00Z"
        #expect(ReviewItem(row) == nil)
        row.detail.startAt = nil
        for percent in [0, 25, 40, 100] {
            row.detail.actionProgress = .init(actionId: UUID(), actionTitle: "原稿を書く", previous: 25, percent: percent)
            #expect(ReviewItem(row) == nil)
        }
    }

    @Test func decodeProgressFromPendingCall() throws {
        let body = #"""
        {"id":"\#(UUID())","call_id":"\#(callID)","item_group":"plan","title":"発表の原稿",
        "detail":{"taskId":"\#(UUID())","actionProgress":{"actionId":"\#(UUID())",
        "actionTitle":"発表の原稿","previous":0,"percent":75}}}
        """#
        let row = try APIClient.decoder.decode(CallItemDTO.self, from: Data(body.utf8))
        let review = try #require(ReviewItem(row))
        #expect(review.note == "あと少し（75%）")
        #expect(row.detail.actionProgress?.pauseOn == nil)
        #expect(review.pause == nil)
        #expect(ReviewSelection([review]).ids == [row.id])
    }

    @Test func pauseDateAloneDoesNotSelectAnUnverifiedTask() throws {
        let body = #"""
        {"id":"\#(UUID())","call_id":"\#(callID)","item_group":"plan","title":"発表",
        "detail":{"taskId":"\#(UUID())","actionProgress":{"actionId":"\#(UUID())",
        "actionTitle":"原稿を書く","previous":0,"percent":50,"pauseOn":"2026-12-08"}}}
        """#
        let row = try APIClient.decoder.decode(CallItemDTO.self, from: Data(body.utf8))
        #expect(row.detail.actionProgress?.pauseOn == "2026-12-08")
        let selection = ReviewSelection([try #require(ReviewItem(row))])
        #expect(selection.ids == [row.id])
        #expect(selection.pause == nil)
    }
}
