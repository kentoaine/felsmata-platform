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
        var completed = false

        func send(using api: APIClient) {
            Task { try? await api.send("POST", "/v1/focus-sessions", self) }
        }
    }

    private var lastEntry: Entry?
    var hasEnded: Bool { lastEntry?.endedAt != nil }

    mutating func start(taskId: UUID, stepId: UUID, plannedMinutes: Int, at time: Date = .now) -> Entry? {
        guard lastEntry == nil || hasEnded, (1...25).contains(plannedMinutes) else { return nil }
        let entry = Entry(taskId: taskId, stepId: stepId, plannedMinutes: plannedMinutes, startedAt: time)
        lastEntry = entry
        return entry
    }

    mutating func end(_ outcome: Outcome, at time: Date = .now) -> Entry? {
        guard var entry = lastEntry, !hasEnded else { return nil }
        entry.endedAt = time
        entry.completed = outcome == .completed
        lastEntry = entry
        return entry
    }
}
