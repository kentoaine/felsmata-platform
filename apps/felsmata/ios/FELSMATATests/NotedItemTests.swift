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
        #expect(session.noted == [NotedItem(group: "task", title: "水理学の課題")])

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

    @Test func clippingCountsUtf16AndKeepsGraphemesWhole() {
        #expect("あいう".clipped(toUTF16: 2) == "あい")
        #expect("a👨‍👩‍👧b".clipped(toUTF16: 3) == "a")
        #expect("a👨‍👩‍👧b".clipped(toUTF16: 9) == "a👨‍👩‍👧")
        #expect("a👨‍👩‍👧b".clipped(toUTF16: 10) == "a👨‍👩‍👧b")
    }
}
