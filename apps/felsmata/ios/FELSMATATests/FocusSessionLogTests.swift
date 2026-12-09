import Foundation
import Testing
@testable import FELSMATA

struct FocusSessionLogTests {
    @Test(arguments: [FocusSessionLog.Outcome.completed, .stopped])
    func sendsStartAndOneEnding(outcome: FocusSessionLog.Outcome) throws {
        let task = UUID(), step = UUID()
        let start = Date(timeIntervalSince1970: 1_000)
        let end = start.addingTimeInterval(300)
        var log = FocusSessionLog()

        let opened = log.start(taskId: task, stepId: step, plannedMinutes: 10, at: start)
        let startBody = try body(of: #require(opened))
        #expect(Set(startBody.keys) == ["taskId", "stepId", "plannedMinutes", "startedAt", "completed"])
        #expect(startBody["taskId"] as? String == task.uuidString)
        #expect(startBody["stepId"] as? String == step.uuidString)
        #expect(startBody["plannedMinutes"] as? Int == 10)
        #expect(startBody["startedAt"] as? String == Timestamp.format(start))
        #expect(startBody["completed"] as? Bool == false)
        #expect(log.start(taskId: task, stepId: step, plannedMinutes: 10, at: end) == nil)

        let closed = log.end(outcome, at: end)
        let endBody = try body(of: #require(closed))
        #expect(Set(endBody.keys) == Set(startBody.keys).union(["endedAt", "pausedSeconds"]))
        #expect(endBody["taskId"] as? String == task.uuidString)
        #expect(endBody["stepId"] as? String == step.uuidString)
        #expect(endBody["plannedMinutes"] as? Int == 10)
        #expect(endBody["startedAt"] as? String == startBody["startedAt"] as? String)
        #expect(endBody["endedAt"] as? String == Timestamp.format(end))
        #expect(endBody["pausedSeconds"] as? Int == 0)
        #expect(endBody["completed"] as? Bool == (outcome == .completed))
        #expect(log.end(.stopped, at: end) == nil)
        #expect(log.end(.completed, at: end) == nil)

        let next = log.start(taskId: task, stepId: step, plannedMinutes: 10, at: end)
        #expect(next?.startedAt == end)
        #expect(next?.endedAt == nil)
    }

    @Test func addsResumedPausesBeforeConvertingToSeconds() {
        let start = Date(timeIntervalSince1970: 1_000)
        var log = FocusSessionLog()
        _ = log.start(taskId: UUID(), stepId: UUID(), plannedMinutes: 10, at: start)
        log.pause(at: start.addingTimeInterval(5))
        log.resume(at: start.addingTimeInterval(15.75))
        log.pause(at: start.addingTimeInterval(20))
        log.resume(at: start.addingTimeInterval(25.75))
        let entry = log.end(.completed, at: start.addingTimeInterval(50))
        #expect(entry?.pausedSeconds == 16)
    }

    @Test func closesOutstandingPauseAndStartsNextSessionAtZero() {
        let start = Date(timeIntervalSince1970: 1_000)
        var log = FocusSessionLog()
        _ = log.start(taskId: UUID(), stepId: UUID(), plannedMinutes: 10, at: start)
        log.pause(at: start.addingTimeInterval(10))
        let entry = log.end(.stopped, at: start.addingTimeInterval(35))
        #expect(entry?.pausedSeconds == 25)

        _ = log.start(taskId: UUID(), stepId: UUID(), plannedMinutes: 10, at: start.addingTimeInterval(40))
        let next = log.end(.completed, at: start.addingTimeInterval(60))
        #expect(next?.pausedSeconds == 0)
    }

    @Test func ignoresDuplicatePause() {
        let start = Date(timeIntervalSince1970: 1_000)
        var log = FocusSessionLog()
        _ = log.start(taskId: UUID(), stepId: UUID(), plannedMinutes: 10, at: start)
        log.pause(at: start.addingTimeInterval(10))
        log.pause(at: start.addingTimeInterval(15))
        log.resume(at: start.addingTimeInterval(30))
        let entry = log.end(.stopped, at: start.addingTimeInterval(40))
        #expect(entry?.pausedSeconds == 20)
    }

    @Test(arguments: [0, 26])
    func ignoresInvalidDurationAndEndingBeforeStart(minutes: Int) {
        var log = FocusSessionLog()
        #expect(log.start(taskId: UUID(), stepId: UUID(), plannedMinutes: minutes) == nil)
        #expect(log.end(.stopped) == nil)
    }

    private func body(of entry: FocusSessionLog.Entry) throws -> [String: Any] {
        let data = try APIClient.encoder.encode(entry)
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
}
