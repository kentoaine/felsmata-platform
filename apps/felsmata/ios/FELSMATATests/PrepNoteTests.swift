import Foundation
import Testing
@testable import FELSMATA

struct PrepNoteTests {
    private func row(_ result: String?, status: String = "done", links: [PrepLinkDTO] = [], next: String? = nil,
                     completedAt: Date? = nil) -> PrepDTO {
        PrepDTO(id: UUID(), status: status, startsAt: nil, stepTitle: "先行研究を読む", result: result,
                resultLinks: links, resultNextStep: next, completedAt: completedAt)
    }

    @Test func httpsのリンクだけを残す() throws {
        let note = try #require(PrepNote(row("要点", links: [
            PrepLinkDTO(title: "講義資料", url: "https://example.ac.jp/a.pdf"),
            PrepLinkDTO(title: "危ない", url: "javascript:alert(1)"),
            PrepLinkDTO(title: "平文", url: "http://example.com"),
        ])))
        #expect(note.links.map(\.title) == ["講義資料"])
    }

    @Test func 返っていない依頼と空の結果は出さない() {
        #expect(PrepNote(row("要点", status: "claimed")) == nil)
        #expect(PrepNote(row("  \n ")) == nil)
        #expect(PrepNote(row("要点", next: "")).map(\.nextStep) == .some(nil))
    }

    @Test func いちばん新しい結果を選ぶ() {
        let old = row("古い", completedAt: Date(timeIntervalSince1970: 0))
        let new = row("新しい", completedAt: Date(timeIntervalSince1970: 100))
        #expect(PrepNote.latest([old, new])?.summary == "新しい")
        #expect(PrepNote.latest(nil) == nil)
    }
}
