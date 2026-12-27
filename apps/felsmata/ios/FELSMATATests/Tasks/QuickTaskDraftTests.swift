import Foundation
import Testing
@testable import FELSMATA

struct QuickTaskDraftTests {
    private let now: Date
    private let calendar: Calendar

    init() throws {
        now = try #require(Timestamp.parse("2026-12-15T12:04:15+09:00"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        self.calendar = calendar
    }

    private func draft(_ text: String) -> QuickTaskDraft {
        var draft = QuickTaskDraft()
        draft.edit(text, now: now, calendar: calendar)
        return draft
    }

    @Test(arguments: [
        ("明日18時までにレポート", "レポート", "2026-12-16T18:00"),
        (" 今日　音読 ", "音読", "2026-12-15T23:59"),
        ("明後日までに提出", "提出", "2026-12-17T23:59"),
        ("来週の月曜までに発表資料", "発表資料", "2026-12-21T23:59"),
        ("発表資料 来週金曜日", "発表資料", "2026-12-25T23:59"),
        ("再来週木曜17時までに提出", "提出", "2026-12-31T17:00"),
        ("金曜 スライド", "スライド", "2026-12-18T23:59"),
        ("火曜日 資料", "資料", "2026-12-15T23:59"),
        ("火曜9時まで 資料", "資料", "2026-12-22T09:00"),
        ("９時半までに準備", "準備", "2026-12-16T09:30"),
        ("作図 13時５分まで", "作図", "2026-12-15T13:05"),
        ("１月２日　原稿を仕上げる", "原稿を仕上げる", "2027-01-02T23:59"),
        ("12月15日10時 返信", "返信", "2027-12-15T10:00"),
    ])
    func deadlines(text: String, title: String, local: String) throws {
        let draft = draft(text)
        let input = try #require(draft.input(categoryID: nil, now: now, calendar: calendar))
        #expect(draft.text == text)
        #expect(draft.suggestion?.title == title)
        #expect(input.title == title)
        #expect(input.dueAt == Timestamp.parse(local + ":00+09:00"))
        #expect(input.plannedAt == nil)
        let payload = try APIClient.encoder.encode(input)
        #expect(!String(decoding: payload, as: UTF8.self).contains("minutes"))
    }

    @Test(arguments: [
        "日報を書く", "今日の振り返り", "明日までの資料", "3時間 読書", "明日18時までに", "金曜", "明日から 出張",
        "明日18時から19時の予定", "金曜までの集計", "18時からの資料", "明日 18時半から 19時半まで",
        "明日 相談 金曜", "2月30日 確認", "13月1日 祝日", "24時 返信", "18時60分 送信", "今日10時 資料",
    ])
    func keepsTitleWithoutInventingADeadline(text: String) throws {
        let draft = draft(text)
        let input = try #require(draft.input(categoryID: nil, now: now, calendar: calendar))
        #expect(draft.suggestion == nil)
        #expect(input.title == text)
        #expect(input.dueAt == nil)
        #expect(input.plannedAt == nil)
    }

    @Test func relativeWeekRespectsFirstWeekdayAndNewYear() throws {
        var mondayFirst = calendar
        mondayFirst.firstWeekday = 2
        let sunday = try #require(Timestamp.parse("2026-12-27T23:40:00+09:00"))
        var entry = QuickTaskDraft()
        entry.edit("来週日曜までに練習", now: sunday, calendar: mondayFirst)
        let value = try #require(entry.input(categoryID: nil, now: sunday, calendar: mondayFirst))
        #expect(value.dueAt == Timestamp.parse("2027-01-03T23:59:00+09:00"))
        #expect(value.plannedAt == nil)
        entry.removeSuggestion()
        let literal = try #require(entry.input(categoryID: nil, now: sunday, calendar: mondayFirst))
        #expect(literal.title == "来週日曜までに練習" && literal.dueAt == nil)
    }

    @Test func leapDayAndLocalTime() throws {
        let now = try #require(Timestamp.parse("2027-12-31T23:30:00+09:00"))
        var draft = QuickTaskDraft()
        draft.edit("2月29日 7時半までに出す", now: now, calendar: calendar)
        let input = try #require(draft.input(categoryID: nil, now: now, calendar: calendar))
        #expect(input.dueAt == Timestamp.parse("2028-02-29T07:30:00+09:00"))
        #expect(TaskMapping.dueText(input.dueAt, now: now, calendar: calendar, includingTime: true) == "2/29 7:30")
        draft.edit("明日0時 片付け", now: now, calendar: calendar)
        #expect(draft.suggestion?.date == Timestamp.parse("2028-01-01T00:00:00+09:00"))
    }

    @Test func dismissedExpressionStaysLiteralUntilChanged() throws {
        var draft = draft("明日18時から読書")
        #expect(draft.suggestion?.starts == true)
        draft.removeSuggestion()
        for text in ["明日18時から読書", "明日18時から読書会"] {
            draft.edit(text, now: now, calendar: calendar)
            let input = try #require(draft.input(categoryID: nil, now: now, calendar: calendar))
            #expect(draft.suggestion == nil)
            #expect(input.title == text)
            #expect(input.dueAt == nil && input.plannedAt == nil)
        }
        draft.edit("明日19時から読書会", now: now, calendar: calendar)
        #expect(draft.suggestion?.title == "読書会")
    }

    @Test func validatesExtractedTitleWithoutCuttingOriginalText() {
        let title = String(repeating: "文", count: TaskField.title.limit)
        var draft = draft("明日 " + title)
        #expect(draft.input(categoryID: nil)?.title == title)
        draft.removeSuggestion()
        #expect(draft.input(categoryID: nil) == nil)
        let long = "明日 " + String(repeating: title, count: 100)
        draft.edit(long, now: now, calendar: calendar)
        #expect(draft.text == long)
        #expect(draft.input(categoryID: nil) == nil)
        draft.edit("   ")
        #expect(draft.input(categoryID: nil) == nil)
    }

    @MainActor @Test func savesThroughRegularTaskCreation() async throws {
        let server = SampleServer(now: now)
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let category = try #require(store.categories.first)
        for (text, title) in [("明日 １８時半から作図", "作図"), ("明日18時までにレポート", "レポート"), ("構成を考える", "構成を考える")] {
            let input = try #require(draft(text).input(categoryID: category.serverID, now: now, calendar: calendar))
            var added: UUID?
            try await store.addTask(input) { added = $0 }.value
            let task = try #require(store.tasks.first { $0.title == title })
            #expect(added == task.id)
            #expect(task.category == category.name)
            #expect(task.dueAt == input.dueAt)
            #expect(task.plannedAt == input.plannedAt)
            if title == "作図" {
                #expect(task.dueAt == nil)
                #expect(task.plannedAt == Timestamp.parse("2026-12-16T18:30:00+09:00"))
            }
        }
        let writes = await server.requests.filter { $0.hasPrefix("POST /v1/tasks") }
        #expect(writes == Array(repeating: "POST /v1/tasks", count: 3))
    }
}
