import Foundation
import Testing
@testable import FELSMATA

struct CallPlacementTests {
    private let weekly = PlacementRuleDTO(kind: "weekly", weekdays: [3, 5], startMinute: 1290, endMinute: 30)
    private let before = PlacementRuleDTO(kind: "before", weekdays: [2], startMinute: 0, endMinute: 720, minutes: 30)

    private func item(_ proposal: PlacementRuleDTO) -> CallItemDTO {
        CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "memory", title: "使わない題名",
                    detail: CallItemDetail(placementRule: proposal))
    }

    @Test func finishDecodesTheLocalOnlyRuleAndDropsMalformedRowsIndividually() throws {
        func row(_ fields: String) -> String {
            #"{"id":"\#(UUID())","call_id":"\#(UUID())","item_group":"memory","title":"作業を置かない","detail":{"placementRule":\#(fields)}}"#
        }
        let data = Data(("[" + [
            row(#"{"kind":"before","weekdays":[2],"startMinute":0,"endMinute":720,"minutes":30}"#),
            row(#"{"kind":"after","minutes":19.5}"#), row(#"{"kind":"after","minutes":"20"}"#),
            row(#"{"kind":"weekly","weekdays":"月","startMinute":540,"endMinute":660}"#), row("[]"),
            row(#"{"kind":"weekly","weekdays":[3,5],"startMinute":1290,"endMinute":30,"minutes":null}"#),
            row(#"{"kind":"after","weekdays":null,"startMinute":null,"endMinute":null,"minutes":90}"#),
        ].joined(separator: ",") + "]").utf8)
        let rows = try APIClient.decoder.decode([CallItemDTO].self, from: data).compactMap { ReviewItem($0) }
        #expect(rows.map(\.title) == ["予定の前 30分", "毎週火・木　21:30–翌0:30", "予定の後 90分"])
        #expect(rows.first?.note == "月　0:00–12:00")
        #expect(rows.allSatisfy { $0.isPlacement && !$0.on })
        #expect(ReviewSelection(rows).localBlocks.isEmpty)
    }

    @Test func onlyApprovedLocalBlocksAreSavedAlongsideOtherKindsOfItems() throws {
        let original = item(before)
        var chosen = try #require(ReviewItem(original))
        chosen.on = true
        let unchecked = try #require(ReviewItem(item(weekly)))
        let task = CallItemDTO(id: UUID(), callId: original.callId, itemGroup: "task", title: "架空のタスク", detail: CallItemDetail())
        let selected = ReviewSelection([chosen, unchecked, try #require(ReviewItem(task))])
        #expect(selected.ids == [task.id])
        #expect(selected.rules.isEmpty && selected.memories.isEmpty && selected.memoryChanges.isEmpty)
        #expect(selected.localBlocks.map(\.id) == [original.id])
        let database = try LocalDatabase(path: nil)
        #expect(try database.saveCallBlocks(selected.localBlocks) == selected.localBlocks)
    }

    @Test(arguments: [true, false])
    func transportReceivesOnlySelectedServerIDs(alongsideMemory: Bool) async throws {
        let placement = item(before)
        var local = try #require(ReviewItem(placement))
        local.on = true
        let memory = CallItemDTO(id: UUID(), callId: placement.callId, itemGroup: "memory", title: "下書きは手書き",
                                 detail: CallItemDetail(memoryChange: .init(action: .add)))
        var change = try #require(ReviewItem(memory))
        change.on = alongsideMemory
        let selection = ReviewSelection([local, change])
        let expected = alongsideMemory ? [memory.id.uuidString.lowercased()] : []
        let url = try #require(URL(string: "https://sample.invalid"))
        let client = APIClient(baseURL: url, accessToken: { "sample" }) { request in
            #expect(request.url?.path == "/v1/calls/\(placement.callId.uuidString.lowercased())/apply")
            #expect(request.url?.query == "supportsMemoryChanges=true&supportsMissedCalls=true&supportsEveningShifts=true&supportsDayAnswers=true&supportsActionProgress=true")
            let sent = try JSONDecoder().decode([String: [String]].self, from: request.httpBody ?? Data())
            #expect(sent == ["acceptedIds": expected])
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (try JSONEncoder().encode(["applied": expected.count]), response)
        }
        let result = try await client.applyCall(placement.callId, accepting: selection.ids)
        #expect(result.applied == expected.count)
        #expect(selection.localBlocks.map(\.id) == [placement.id])
        #expect(selection.memoryChanges.count == expected.count && selection.memories.isEmpty)
    }

    @Test func invalidAndConflictingItemsNeverBecomeMemoriesOrRules() {
        let invalid: [PlacementRuleDTO] = [
            .init(kind: "unknown", minutes: 15), .init(kind: "before"), .init(kind: "before", minutes: 9),
            .init(kind: "after", minutes: 91), .init(kind: "before", weekdays: [], minutes: 10),
            .init(kind: "after", weekdays: [2, 2], minutes: 10), .init(kind: "after", weekdays: [8], minutes: 30),
            .init(kind: "before", startMinute: 600, minutes: 30), .init(kind: "weekly", startMinute: 540, endMinute: 600),
            .init(kind: "weekly", weekdays: [2], startMinute: 0, endMinute: 1440),
            .init(kind: "weekly", weekdays: [2], startMinute: 540, endMinute: 540),
            .init(kind: "weekly", weekdays: [2], startMinute: 540, endMinute: 600, minutes: 20),
        ]
        for candidate in invalid { #expect(ReviewItem(item(candidate)) == nil) }
        var row = item(before)
        row.itemGroup = "plan"
        #expect(ReviewItem(row) == nil)
        row.itemGroup = "memory"
        for conflict in [CallItemDetail(taskId: UUID()), CallItemDetail(restMinutes: 20), CallItemDetail(lasting: false),
                         CallItemDetail(memoryChange: .init(action: .add)), CallItemDetail(callRule: .init(kind: .stopMorning))] {
            row.detail = conflict
            row.detail.placementRule = before
            #expect(ReviewItem(row) == nil)
        }
    }

    @Test func matchingPhonePreferenceAndOtherDaysSurviveRepeatedApprovalAndChangedMinutes() throws {
        let db = try LocalDatabase(path: nil)
        let hours = try #require(weekly.block(id: UUID()))
        let phone = LifeBlock(kind: .other, blocksTasks: false, schedule: hours.schedule)
        let first = try #require(before.block(id: UUID()))
        var another = before
        another.weekdays = [3]
        let otherDay = try #require(another.block(id: UUID()))
        try db.save(phone)
        _ = try db.saveCallBlocks([hours, first, otherDay])
        var replacement = before
        replacement.minutes = 10
        let shorter = try #require(replacement.block(id: UUID()))
        let repeated = try #require(weekly.block(id: UUID()))
        let saved = try db.saveCallBlocks([repeated, shorter, shorter])
        #expect(saved.map(\.id) == [phone.id, hours.id, first.id, otherDay.id])
        #expect(saved.filter(\.blocksCalls) == [phone])
        #expect(saved.map(\.schedule) == [phone.schedule, hours.schedule, shorter.schedule, otherDay.schedule])
    }
}
