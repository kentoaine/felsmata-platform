import Foundation
import Testing
@testable import FELSMATA

struct CallOneOffTests {
    private let start = "2026-12-08T19:00:00+09:00"

    private func plan(end: String? = nil) -> CallItemDTO {
        CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "plan", title: "架空の集まり",
                    detail: CallItemDetail(startAt: start, oneOff: .init(endAt: end)))
    }

    @Test func defaultIsTwoHoursAndSelectionMatchesTasks() throws {
        let row = plan()
        let copy = try APIClient.decoder.decode(CallItemDTO.self, from: APIClient.encoder.encode(row))
        #expect(copy == row)
        let startDate = try #require(Timestamp.parse(start))
        let end = startDate.addingTimeInterval(7200)
        var review = try #require(ReviewItem(row))
        let task = CallItemDTO(id: UUID(), callId: row.callId, itemGroup: "task", title: "下書き", detail: CallItemDetail())
        let regular = try #require(ReviewItem(task))
        #expect(review.on && review.on == regular.on)
        #expect(review.title == row.title && !review.isRest)
        #expect(review.note == LifeBlock.Schedule.once(start: startDate, end: end).summary)
        let selected = ReviewSelection([review, regular])
        #expect(selected.ids == [task.id] && selected.memories.isEmpty)
        review.on = false
        #expect(ReviewSelection([review]).localBlocks.isEmpty)
        let db = try LocalDatabase(path: nil)
        #expect(try db.lifeBlocks().isEmpty)
        let saved = try db.saveCallBlocks(selected.localBlocks, now: startDate)
        #expect(saved == [LifeBlock(id: row.id, kind: .other, name: row.title, schedule: .once(start: startDate, end: end))])
        #expect(ReviewItem(plan(), blocks: saved) == nil)
        let today = LifeBlockSchedule.plan(calendarEvents: [], blocks: saved, now: startDate)
        #expect(today.events == [BusyInterval(start: startDate, end: end, title: "", noTaskOnly: true)])
        let yesterday = startDate.addingTimeInterval(-86400)
        let future = FutureBusy.input(calendarEvents: [], blocks: saved, now: yesterday)
        #expect(future.busy == [FutureBusyInterval(start: startDate, end: end, noTaskOnly: true)])
        let calls = LifeBlockSchedule.callBusy(calendarEvents: [], blocks: saved, now: yesterday)
        #expect(calls.avoidCalls == [CallRules.Span(start: startDate, end: end)])
    }

    @Test func explicitEndAndCalendarDuplicatesEvenOnFutureDays() throws {
        let row = plan(end: "2026-12-09T00:30:00+09:00")
        let from = try #require(Timestamp.parse(start))
        let to = from.addingTimeInterval(5.5 * 3600)
        let review = try #require(ReviewItem(row))
        #expect(review.localBlock?.schedule == .once(start: from, end: to))
        #expect(ReviewItem(row, readEvents: { _, _ in [BusyInterval(start: from, end: to, title: "")] }) == nil)
        #expect(ReviewItem(row, readEvents: { _, _ in [BusyInterval(start: from, end: to, title: "", noTaskOnly: true)] }) != nil)
    }

    @Test func brokenRowsDoNotDefaultOrBecomeServerPlans() throws {
        for end in [start, "2026-12-08T18:00:00+09:00", "invalid"] { #expect(ReviewItem(plan(end: end)) == nil) }
        var row = plan()
        row.detail.restMinutes = 20
        #expect(ReviewItem(row) == nil)
        row.detail = CallItemDetail(oneOff: .init())
        #expect(ReviewItem(row) == nil)
        let rows = ["null", "12", #""invalid""#].map { value in
            #"{"id":"\#(UUID())","call_id":"\#(UUID())","item_group":"plan","title":"外出","detail":{"startAt":"\#(start)","oneOff":{"endAt":\#(value)}}}"#
        }
        let data = Data(("[" + rows.joined(separator: ",") + "]").utf8)
        #expect(try APIClient.decoder.decode([CallItemDTO].self, from: data).compactMap { ReviewItem($0) }.count == 1)
    }
}
