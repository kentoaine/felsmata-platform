import Foundation
import GRDB

struct ProgressDestination: Identifiable {
    @TaskLocal static var enabled: Bool = Bundle.main.object(forInfoDictionaryKey: "FELSMATA_PROGRESS_TREE") as? Bool == true
    static let readsLinks = Bundle.main.object(forInfoDictionaryKey: "FELSMATA_PROGRESS_LINKS") as? Bool == true
    let id = UUID()
    let owner: UUID
    let reminder: FocusReminders.Start?
    var evening: Bool { reminder == nil }
}

extension Store {
    func openProgress(after reminder: FocusReminders.Start? = nil) {
        guard ProgressDestination.enabled, let owner = profile?.userId, !needsOnboarding,
              !schedulingStopped, database.owner == nil || database.owner == owner, !showsFocus else { return }
        progressDestination = ProgressDestination(owner: owner, reminder: reminder)
    }

    func ownsProgress(_ destination: ProgressDestination) -> Bool {
        destination.owner == profile?.userId && (database.owner == nil || database.owner == destination.owner)
            && !schedulingStopped && progressDestination?.id == destination.id
    }

    func fetchProgress(_ destination: ProgressDestination) async throws {
        guard ownsProgress(destination) else { throw CancellationError() }
        if let target = destination.reminder {
            await waitForProgress(in: target.taskID)
            guard ownsProgress(destination) else { throw CancellationError() }
            let latest: TaskDTO = try await api.get("/v1/tasks/\(target.taskID.uuidString)")
            guard ownsProgress(destination), latest.id == target.taskID, latest.status != "inbox",
                  latest.fmTaskNodes != nil else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
            mergeTasks([latest])
        } else {
            let latest: TasksResponse = try await api.get("/v1/tasks")
            guard ownsProgress(destination) else { throw CancellationError() }
            apply(latest, now: sources.now())
            _ = await refreshPlan(syncCalls: false)
        }
    }
}

/// 待ちと残り時間にはアカウントの書き込み先がない。本人ごとの端末DBにだけ置く。
struct ProgressNote: Codable, FetchableRecord, PersistableRecord, Equatable {
    static let databaseTableName = "progressNote"
    let id: UUID
    let task: UUID
    let percent: Int?
    var waiting: String?
    var remaining: Int?
    var reportedAt: Date?

    init(task: UUID, action: UUID, percent: Int) {
        id = action
        self.task = task
        self.percent = percent
    }

    init(task: UUID, node: TaskNode) {
        id = node.id
        self.task = task
        percent = node.progressPercent
    }

    func matches(_ node: TaskNode, in taskID: UUID) -> Bool {
        task == taskID && id == node.id && node.isAction && !node.done && node.archivedAt == nil && node.progressPercent == percent
    }

    static func createTable(_ db: Database) throws {
        try db.create(table: databaseTableName) { table in
            table.primaryKey("id", .blob)
            table.column("task", .blob).notNull()
            table.column("percent", .integer)
            table.column("waiting", .text)
            table.column("remaining", .integer)
            table.column("reportedAt", .datetime)
        }
    }
}

extension LocalDatabase {
    func progressNotes() throws -> [UUID: ProgressNote] {
        try queue.read { db in
            Dictionary(uniqueKeysWithValues: try ProgressNote.fetchAll(db).map { ($0.id, $0) })
        }
    }

    func recordProgress(_ note: ProgressNote) throws {
        try queue.write { db in
            if note.waiting == nil && note.remaining == nil && note.reportedAt == nil {
                _ = try ProgressNote.deleteOne(db, key: note.id)
            } else {
                try note.save(db)
            }
        }
    }
}

extension TaskNode {
    func remainingEstimate(_ note: ProgressNote?, in taskID: UUID) -> Int? {
        if done { return 0 }
        if let note, note.matches(self, in: taskID), let value = note.remaining { return value }
        guard let minutes, minutes > 0, let checkpoint else { return nil }
        return Int(ceil(Double(minutes) * Double(100 - checkpoint.rawValue) / 100))
    }

    func reported(on day: String, in taskID: UUID, note: ProgressNote?) -> Bool {
        if let doneAt { return Timestamp.planDay(doneAt) == day }
        guard let note, note.matches(self, in: taskID), let at = note.reportedAt else { return false }
        return Timestamp.planDay(at) == day
    }
}

extension Store {
    func tomorrowStep(after now: Date, notes: [UUID: ProgressNote]) -> (TaskItem, TaskNode)? {
        guard let tomorrow = LifeBlockSchedule.planWindow(now: now)?.upperBound else { return nil }
        func available(_ node: TaskNode, in task: TaskItem) -> Bool {
            guard !node.done else { return false }
            guard let note = notes[node.id], note.matches(node, in: task.id) else { return true }
            return note.waiting == nil
        }
        let agreed = tasks.filter { task in
            !task.isDone && task.plannedAt.map { Timestamp.planDay($0) == Timestamp.planDay(tomorrow) } == true
        }.sorted { ($0.plannedAt ?? .distantFuture) < ($1.plannedAt ?? .distantFuture) }
        for task in agreed {
            if let node = task.actions.first(where: { available($0, in: task) }) {
                return (task, node)
            }
        }
        for plan in currentPlan(at: now)?.spread ?? [] {
            guard let task = task(plan.taskId), !task.isDone, plan.matches(task),
                  let steps = plan.days.first(where: { $0.date == Timestamp.planDay(tomorrow) })?.steps else { continue }
            for step in steps where step.minutes > 0 {
                // 今夜の予定だけでは完了とみなさず、明日の工程までを先頭から確かめる。
                guard let index = task.actions.firstIndex(where: { $0.id == step.actionId && !$0.done }) else { continue }
                if let node = task.actions[...index].first(where: { available($0, in: task) }) {
                    return (task, node)
                }
            }
        }
        return nil
    }
}

struct ProgressLinks: Decodable {
    struct Link: Decodable, Identifiable {
        struct End: Decodable {
            let taskId: UUID
            let nodeId: UUID?
            let missing: Bool
        }
        let id: UUID
        let state, kind: String
        let prerequisite: String?
        let from, to: End
    }

    let links: [Link]

    func references(for task: UUID) -> [Link] {
        links.filter {
            $0.state == "confirmed" && ["part", "requires", "before"].contains($0.kind)
                && !$0.from.missing && !$0.to.missing && ($0.to.taskId == task || $0.from.taskId == task)
        }
    }
}
