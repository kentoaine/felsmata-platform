import Foundation
import Testing
@testable import FELSMATA

struct MemoryContextTests {
    @Test func decodesLongAndShortMemoriesWithoutContextColumns() throws {
        let data = Data(#"""
        {"memories":[
          {"id":"\#(UUID())","kind":"long","body":"演習は金曜","expires_at":null},
          {"id":"\#(UUID())","kind":"short","body":"今週は実習","expires_at":"2026-12-23T00:00:00Z"},
          {"id":"\#(UUID())","kind":"long","body":"教材は新版","context_kind":null,"context":null}
        ]}
        """#.utf8)
        let rows = try APIClient.decoder.decode(MemoriesResponse.self, from: data).memories
        #expect(rows.map(\.body) == ["演習は金曜", "今週は実習", "教材は新版"])
        #expect(rows.allSatisfy { $0.contextLabel == nil && $0.context == nil })
        #expect(rows[1].expiresAt == Timestamp.parse("2026-12-23T00:00:00Z"))
    }

    @Test func showsShortLabelsAndKeepsOvernightTimesAndPlaceLabels() throws {
        let data = Data(#"""
        {"memories":[
          {"id":"\#(UUID())","kind":"long","body":"家では集中しにくい","context_kind":"place",
           "context":{"place":"home","stance":"avoid","load":"any"}},
          {"id":"\#(UUID())","kind":"long","body":"夜は重い作業が進む","context_kind":"time",
           "context":{"startMinute":1260,"endMinute":60,"weekdays":[2,4],"stance":"suits","load":"heavy"}},
          {"id":"\#(UUID())","kind":"long","body":"図を先に描く","context_kind":"way","context":null},
          {"id":"\#(UUID())","kind":"long","body":"ゼミは水曜3限","context_kind":"fact","context":null}
        ]}
        """#.utf8)
        let rows = try APIClient.decoder.decode(MemoriesResponse.self, from: data).memories
        #expect(rows.compactMap(\.contextLabel) == ["場所", "時間帯", "進め方", "事実"])
        #expect(rows[0].context == MemoryContextDTO(stance: "avoid", load: "any", place: "home"))
        #expect(rows[1].context == MemoryContextDTO(stance: "suits", load: "heavy", startMinute: 1260, endMinute: 60, weekdays: [2, 4]))
        #expect(rows[2].context == nil && rows[3].context == nil)
    }

    @MainActor @Test func reviewOnlyIndexesTheBodyOfASelectedChange() throws {
        let data = Data(#"""
        {"id":"\#(UUID())","call_id":"\#(UUID())","item_group":"memory","title":"夜のほうが重い作業が進む",
         "detail":{"lasting":true,"memoryChange":{"action":"update","id":"\#(UUID())","before":"午後は重い作業が進む",
           "contextKind":"time","context":{"startMinute":1140,"endMinute":1440,"weekdays":null,"stance":"suits","load":"heavy"}}}}
        """#.utf8)
        let item = try APIClient.decoder.decode(CallItemDTO.self, from: data)
        var review = try #require(ReviewItem(item))
        #expect(review.memoryChange?.contextKind == "time")
        #expect(review.memoryChange?.context?.endMinute == 1440)
        #expect(ReviewSelection([review]).ids.isEmpty)
        #expect(ReviewSelection([review]).memoryChanges.isEmpty)
        review.on = true
        let selected = ReviewSelection([review])
        #expect(selected.ids == [item.id])
        #expect(selected.memories.isEmpty)
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["午後は重い作業が進む"])
        try index.remember(changes: selected.memoryChanges)
        #expect(try index.all().map(\.body) == [item.title])
    }
}
