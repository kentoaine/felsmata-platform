import Foundation
import Testing
@testable import FELSMATA

struct MemoryIndexTests {
    @Test func replayedChangesReplaceIndexedTextAndRemoveOldMatches() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        let old = "前の版の教材を使っている"
        let gone = "金曜の夕方は演習がある"
        try index.remember([old, gone])
        let edits = [MemoryIndex.Change(before: old, after: "教材は新版"), MemoryIndex.Change(before: gone)]
        for _ in 1...2 { try index.remember(changes: edits) }
        #expect(try index.all().map(\.body) == ["教材は新版"])
        #expect(try index.search("金曜の夕方").isEmpty)
        #expect(try index.search("教材は新版").first == "教材は新版")
    }

    @Test func oldLongBodiesAreMatchedAsIndexedWhenUpdatingOrRemoving() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        let old = String(repeating: "資料", count: 160)
        try index.remember([old, old])
        #expect(try index.all().count == 1)
        try index.remember(changes: [.init(before: old)])
        #expect(try index.all().isEmpty)
    }

    @Test func findsTheClosestSentence() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["明日の発表資料のスライドを仕上げたい", "週末は実家に帰って犬の散歩をする", "短い"])
        try index.remember(["明日の発表資料のスライドを仕上げたい"])
        #expect(try index.all().count == 2)
        #expect(try index.search("発表資料のスライド").first == "明日の発表資料のスライドを仕上げたい")
    }

    @Test func forgetRemovesASentence() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["夜は23時までに作業を切り上げたい"])
        let id = try #require(try index.all().first?.id)
        try index.forget(id)
        #expect(try index.all().isEmpty)
    }
}
