import Foundation
import Testing
@testable import FELSMATA

/// 通話中にキャラクターが拾うメモ（note_item）の受け取り方。サーバーには送らない。
@MainActor
struct NotedItemTests {
    private func resumed() throws -> CallSession {
        let url = try #require(URL(string: "https://sample.invalid"))
        let api = APIClient(baseURL: url, accessToken: { "sample" }, transport: { _ in throw URLError(.notConnectedToInternet) })
        let store = Store(api: api, database: try LocalDatabase(path: nil),
                          sources: DeviceSources(healthMetrics: { _ in [] }, events: { _, _ in [] }, currentPlace: { nil }))
        let record = TranscriptRecord(callId: UUID().uuidString, at: .now, text: "本人: 水理学", conversationId: nil, noted: nil)
        return CallSession(resuming: record, store: store)
    }

    @Test func notedItemsStayWithinTheServerLimits() throws {
        let session = try resumed()
        func note(_ group: String, _ title: String) -> String {
            let body = ["group": group, "title": title]
            return session.handleTool(name: "note_item", parameters: (try? JSONSerialization.data(withJSONObject: body)) ?? Data()).text
        }

        #expect(note("task", "   ") == "ignored")
        #expect(note("task", " 水理学の課題 ") == "noted")
        #expect(note("task", "水理学の課題") == "noted")
        #expect(session.noted == Array(repeating: NotedItem(group: "task", title: "水理学の課題"), count: 2))

        #expect(note("memory", String(repeating: "👨‍👩‍👧", count: 100)).isEmpty == false)
        let emoji = try #require(session.noted.last)
        #expect(emoji.title.utf16.count <= 200)

        for index in 0..<40 { _ = note("task", "項目\(index)") }
        #expect(session.noted.count == 30)
    }

    @Test func notedItemsKeepTheAgreedDueAndStartForTasksOnly() throws {
        let session = try resumed()
        func note(_ body: [String: String]) {
            _ = session.handleTool(name: "note_item", parameters: (try? JSONSerialization.data(withJSONObject: body)) ?? Data())
        }

        note(["group": "task", "title": "英語のスライドを作る", "due": "2026-12-15", "start": " 2026-12-12 19:00 "])
        note(["group": "plan", "title": "数学の課題", "due": "", "start": "2026-12-13 10:00"])
        note(["group": "memory", "title": "午前は研究室", "due": "2026-12-15"])
        #expect(session.noted == [
            NotedItem(group: "task", title: "英語のスライドを作る", dueAt: "2026-12-15", startAt: "2026-12-12 19:00"),
            NotedItem(group: "plan", title: "数学の課題", dueAt: nil, startAt: "2026-12-13 10:00"),
            NotedItem(group: "memory", title: "午前は研究室"),
        ])
    }

    @Test(arguments: ["task", "plan"])
    func sameTitleNotesKeepTheirOwnTimesInCallOrder(group: String) throws {
        let session = try resumed()
        func note(_ due: String, _ start: String = "") throws {
            let body = ["group": group, "title": "図版を作る", "due": due, "start": start]
            let data = try JSONSerialization.data(withJSONObject: body)
            #expect(session.handleTool(name: "note_item", parameters: data).text == "noted")
        }
        try note("", "2026-12-12 10:00")
        try note("2026-12-14")
        try note("2026-12-15 18:00", "2026-12-12 14:00")
        try note("")
        #expect(session.noted == [
            NotedItem(group: group, title: "図版を作る", startAt: "2026-12-12 10:00"),
            NotedItem(group: group, title: "図版を作る", dueAt: "2026-12-14"),
            NotedItem(group: group, title: "図版を作る", dueAt: "2026-12-15 18:00", startAt: "2026-12-12 14:00"),
            NotedItem(group: group, title: "図版を作る"),
        ])
    }

    @Test func candidateDoesNotReplaceAnOrdinaryNoteAndCanRetryAtCapacity() throws {
        let session = try resumed()
        let ordinary = NotedItem(group: "plan", title: "準備", dueAt: "2026-12-15")
        let candidate = NotedItem(group: "plan", title: "準備", candidateId: UUID())
        #expect(session.keepNote(ordinary, group: .plan))
        #expect(session.keepNote(candidate, group: .plan))
        #expect(session.noted == [ordinary, candidate])
        for _ in 2..<CallSession.notedLimit {
            #expect(session.keepNote(ordinary, group: .plan))
        }
        let full = session.noted
        #expect(session.keepNote(candidate, group: .plan))
        #expect(!session.keepNote(ordinary, group: .plan))
        #expect(session.noted == full)
        #expect(session.caught.count == CallSession.notedLimit)
    }

    @Test func onlyIdentifiedDeadlineChangesAndNewTasksCanBeSelected() throws {
        let detail = CallItemDetail(dueAt: "2026-12-15T14:59:00.000Z")
        var row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "plan", title: "図版を作る", detail: detail)
        var unresolved = try #require(ReviewItem(row, calendar: Timestamp.planCalendar))
        #expect(unresolved.note.contains("締切 12/15 23:59"))
        #expect(unresolved.note.contains("反映できません"))
        #expect(!unresolved.on)
        unresolved.on = true
        row.id = UUID()
        row.detail.taskId = UUID()
        let change = try #require(ReviewItem(row, calendar: Timestamp.planCalendar))
        #expect(change.note == "締切 12/15 23:59")
        row = CallItemDTO(id: UUID(), callId: row.callId, itemGroup: "task", title: "表を作る", detail: detail)
        let added = try #require(ReviewItem(row, calendar: Timestamp.planCalendar))
        #expect(added.note == change.note)
        #expect(ReviewSelection([unresolved, change, added]).ids == [change.id, added.id])
    }

    @Test(arguments: ["task", "plan"])
    func unreadableDeadlineIsVisibleAndCannotBeApplied(group: String) throws {
        let detail = try APIClient.decoder.decode(CallItemDetail.self, from: Data(#"{"invalidDue":true}"#.utf8))
        let item = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: group, title: "図版を作る", detail: detail)
        let review = try #require(ReviewItem(item))
        #expect(review.note.contains("締切を読み取れません"))
        #expect(!review.canApply && !review.on)
        #expect(ReviewSelection([review]).ids.isEmpty)
    }

    @Test func clippingCountsUtf16AndKeepsGraphemesWhole() {
        #expect("あいう".clipped(toUTF16: 2) == "あい")
        #expect("a👨‍👩‍👧b".clipped(toUTF16: 3) == "a")
        #expect("a👨‍👩‍👧b".clipped(toUTF16: 9) == "a👨‍👩‍👧")
        #expect("a👨‍👩‍👧b".clipped(toUTF16: 10) == "a👨‍👩‍👧b")
    }
}
