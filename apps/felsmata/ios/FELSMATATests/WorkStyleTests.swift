import Foundation
import Testing
@testable import FELSMATA

struct WorkStyleTests {
    private let specs = [
        TaskKindDTO(kind: "slides", label: "スライド作成", unit: "枚", defaultQuantity: 20, maxQuantity: 200,
                    phases: [.init(key: "outline", name: "構成を決める", todo: "", skippable: true)])
    ]

    private func item(group: String, weight: WeightChangeDTO?) -> CallItemDTO {
        CallItemDTO(id: UUID(), callId: UUID(), itemGroup: group, title: "題名", detail: CallItemDetail(weight: weight))
    }

    @Test func approvalsOnlyChangePhaseOmissions() {
        #expect(WorkStyle.chip(skip: true) == "省略")
        #expect(WorkStyle.chip(skip: false) == "省略を取り消す")
        var weight = WeightChangeDTO(kind: "slides", phaseKey: "outline", change: "restore", multiplier: 0.75, skip: false)
        #expect(ReviewItem(item(group: "memory", weight: weight))?.isWorkStyle == true)
        for change in ["shorter", "longer", "skip"] {
            weight.change = change
            #expect(ReviewItem(item(group: "memory", weight: weight)) == nil)
        }
        weight.skip = true
        weight.phaseKey = "*"
        #expect(ReviewItem(item(group: "memory", weight: weight)) == nil)
    }

    @Test func namesComeFromTheKindTable() {
        #expect(WorkStyle.kindLabel("slides", in: specs) == "スライド作成")
        #expect(WorkStyle.phaseName(kind: "slides", phaseKey: "outline", in: specs) == "構成を決める")
        #expect(WorkStyle.phaseName(kind: "slides", phaseKey: "*", in: specs) == "全体")
        #expect(WorkStyle.phaseName(kind: "slides", phaseKey: "none", in: specs) == nil)
        #expect(WorkStyle.kindLabel("unknown", in: specs) == nil)
    }

    @Test func onlyMemoryItemsWithWeightAreWorkStyle() {
        let weight = WeightChangeDTO(kind: "slides", phaseKey: "outline", change: "skip", multiplier: 1, skip: true)
        #expect(ReviewItem(item(group: "memory", weight: weight))?.isWorkStyle == true)
        #expect(ReviewItem(item(group: "memory", weight: nil))?.isWorkStyle == false)
        #expect(ReviewItem(item(group: "task", weight: weight)) == nil)
    }

    @Test func weightsDecodeFromServerShape() throws {
        let json = #"{"weights":[{"kind":"slides","phaseKey":"outline","multiplier":0.75,"skip":false,"source":"call","updatedAt":"2026-12-11T09:00:00+09:00"}]}"#
        let decoded = try APIClient.decoder.decode(TaskWeightsResponse.self, from: Data(json.utf8))
        #expect(decoded.weights.first?.id == "slides/outline")
        #expect(decoded.weights.first?.multiplier == 0.75)
    }

    @Test func sharesDecodeAndNameState() throws {
        let json = #"{"shares":[{"group_id":"2D1F3C58-0000-4000-8000-000000000001","scope":"overall","policy_version":"v1","confirmed_at":"2026-12-11T09:00:00+09:00","consent_current":true},{"group_id":"2D1F3C58-0000-4000-8000-000000000002","scope":"hidden","policy_version":null,"confirmed_at":null,"consent_current":true}]}"#
        let shares = try APIClient.decoder.decode(MySharesResponse.self, from: Data(json.utf8)).shares
        #expect(shares.count == 2)
        #expect(ShareSettings.state(shares[0]) == "総合の段階")
        #expect(ShareSettings.state(shares[1]) == "非公開")
        var stale = shares[0]
        stale.consentCurrent = false
        #expect(ShareSettings.state(stale) == "同意の更新が必要")
    }
}
