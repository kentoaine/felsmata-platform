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
