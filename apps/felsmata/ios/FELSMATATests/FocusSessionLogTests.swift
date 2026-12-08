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
        #expect(Set(endBody.keys) == Set(startBody.keys).union(["endedAt"]))
        #expect(endBody["taskId"] as? String == task.uuidString)
        #expect(endBody["stepId"] as? String == step.uuidString)
        #expect(endBody["plannedMinutes"] as? Int == 10)
        #expect(endBody["startedAt"] as? String == startBody["startedAt"] as? String)
        #expect(endBody["endedAt"] as? String == Timestamp.format(end))
        #expect(endBody["completed"] as? Bool == (outcome == .completed))
        #expect(log.end(.stopped, at: end) == nil)
        #expect(log.end(.completed, at: end) == nil)

        let next = log.start(taskId: task, stepId: step, plannedMinutes: 10, at: end)
        #expect(next?.startedAt == end)
        #expect(next?.endedAt == nil)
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
