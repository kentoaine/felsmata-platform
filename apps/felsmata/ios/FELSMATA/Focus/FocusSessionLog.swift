import Foundation

struct FocusSessionLog {
    enum Outcome {
        case completed, stopped
    }

    struct Entry: Encodable {
        let taskId: UUID
        let stepId: UUID
        let plannedMinutes: Int
        let startedAt: Date
        var endedAt: Date?
        var pausedSeconds: Int?
        var completed = false

        func send(using api: APIClient) {
            Task { try? await api.send("POST", "/v1/focus-sessions", self) }
        }
    }

    private var lastEntry: Entry?
    private var pausedAt: Date?
    private var pausedDuration: TimeInterval = 0
    var hasEnded: Bool { lastEntry?.endedAt != nil }

    mutating func start(taskId: UUID, stepId: UUID, plannedMinutes: Int, at time: Date = .now) -> Entry? {
        guard lastEntry == nil || hasEnded, (1...25).contains(plannedMinutes) else { return nil }
        let entry = Entry(taskId: taskId, stepId: stepId, plannedMinutes: plannedMinutes, startedAt: time)
        lastEntry = entry
        pausedDuration = 0
        return entry
    }

    mutating func pause(at time: Date = .now) {
        guard lastEntry != nil, !hasEnded, pausedAt == nil else { return }
        pausedAt = time
    }

    mutating func resume(at time: Date = .now) {
        guard let pausedAt else { return }
        pausedDuration += max(0, time.timeIntervalSince(pausedAt))
        self.pausedAt = nil
    }

    mutating func end(_ outcome: Outcome, at time: Date = .now) -> Entry? {
        guard var entry = lastEntry, !hasEnded else { return nil }
        resume(at: time)
        entry.endedAt = time
        entry.pausedSeconds = Int(min(pausedDuration, max(0, time.timeIntervalSince(entry.startedAt))))
        entry.completed = outcome == .completed
        lastEntry = entry
        return entry
    }
}
