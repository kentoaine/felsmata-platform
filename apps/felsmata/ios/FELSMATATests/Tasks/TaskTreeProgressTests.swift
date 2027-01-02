import Foundation
import Testing
@testable import FELSMATA

struct TaskTreeProgressTests {
    @Test func absoluteCorrectionIsNeverDiscountedTwice() throws {
        let task = UUID()
        var node = TaskNode(id: UUID(), title: "工程", isAction: true, position: 0, minutes: 25, progressPercent: 50)
        #expect(node.remainingEstimate(nil, in: task) == 13)
        var note = ProgressNote(task: task, node: node)
        note.remaining = 8
        #expect(node.remainingEstimate(note, in: task) == 8)
        #expect(node.remainingEstimate(note, in: UUID()) == 13)
        node.progressPercent = 75
        #expect(node.remainingEstimate(note, in: task) == 7)
        node.doneAt = .now
        #expect(node.remainingEstimate(note, in: task) == 0)
    }

    @Test func localWaitIsReversibleAndErasedWithDeviceData() throws {
        let db = try LocalDatabase(path: nil, owner: UUID())
        let node = TaskNode(id: UUID(), title: "工程", isAction: true, position: 0)
        var note = ProgressNote(task: UUID(), node: node)
        note.waiting = "資料待ち"
        try db.recordProgress(note)
        #expect(try db.progressNotes()[node.id] == note)
        note.waiting = nil
        try db.recordProgress(note)
        #expect(try db.progressNotes().isEmpty)
        note.remaining = 12
        try db.recordProgress(note)
        try db.eraseAll()
        #expect(try db.progressNotes().isEmpty)
    }

    @Test func noReportIsNotAnAccomplishmentAndDayChangesAtFour() throws {
        let task = UUID()
        var node = TaskNode(id: UUID(), title: "工程", isAction: true, position: 0, progressPercent: 50)
        #expect(!node.reported(on: "2026-01-01", in: task, note: nil))
        var note = ProgressNote(task: task, node: node)
        note.reportedAt = try #require(Timestamp.parse("2026-01-01T18:59:59Z"))
        #expect(node.reported(on: "2026-01-01", in: task, note: note))
        node.doneAt = try #require(Timestamp.parse("2026-01-01T19:00:00Z"))
        #expect(!node.reported(on: "2026-01-01", in: task, note: note))
        #expect(node.reported(on: "2026-01-02", in: task, note: note))
    }
}
