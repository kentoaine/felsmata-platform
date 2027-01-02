import Foundation
import GRDB
import os

/// 再送前に工程と元の進捗を読み直す。本文やタスク名は保存しない。
struct PendingProgressEdit: Codable, FetchableRecord, PersistableRecord, Identifiable, Equatable {
    static let databaseTableName = "pendingProgressEdit"
    let operation: UUID
    let id: UUID
    let task: UUID
    let owner: UUID
    let wasDone: Bool
    let beforePercent: Int?
    let done: Bool?
    let percent: Int?
    let recordedAt: Date

    init(owner: UUID, task: UUID, node: TaskNode, patch: TaskNodePatch, at: Date) {
        operation = UUID()
        id = node.id
        self.task = task
        self.owner = owner
        wasDone = node.done
        beforePercent = node.progressPercent
        done = patch.done
        percent = patch.progressPercent
        recordedAt = at
    }

    var patch: TaskNodePatch { TaskNodePatch(done: done, progressPercent: percent) }

    func alreadySaved(_ node: TaskNode) -> Bool {
        if let done { return node.done == done }
        return !node.done && percent != nil && node.progressPercent == percent
    }

    func canRetry(_ node: TaskNode) -> Bool {
        node.id == id && node.isAction && node.archivedAt == nil && node.done == wasDone && node.progressPercent == beforePercent
    }

    static func createTable(_ db: Database) throws {
        try db.create(table: databaseTableName) { table in
            table.primaryKey("id", .blob)
            table.column("operation", .blob).notNull()
            table.column("task", .blob).notNull()
            table.column("owner", .blob).notNull()
            table.column("wasDone", .boolean).notNull()
            table.column("beforePercent", .integer)
            table.column("done", .boolean)
            table.column("percent", .integer)
            table.column("recordedAt", .datetime).notNull()
        }
    }
}

extension LocalDatabase {
    func pendingEdits(for user: UUID) throws -> [PendingProgressEdit] {
        try queue.read { db in
            try PendingProgressEdit.fetchAll(db).filter { $0.owner == user }.sorted { $0.recordedAt < $1.recordedAt }
        }
    }

    func retainEdit(_ edit: PendingProgressEdit) throws {
        try queue.write { db in try edit.save(db) }
    }

    func removeEdit(_ edit: PendingProgressEdit) throws {
        try queue.write { db in
            if try PendingProgressEdit.fetchOne(db, key: edit.id)?.operation == edit.operation {
                _ = try PendingProgressEdit.deleteOne(db, key: edit.id)
            }
        }
    }
}

extension Store {
    func sendProgress(_ edit: PendingProgressEdit, destination: ProgressDestination, retry: Bool) async throws {
        let changed = APIClient.Failure.server(status: 409, code: "task_changed")
        guard ownsProgress(destination), edit.owner == destination.owner else { throw CancellationError() }
        if retry {
            let latest: TaskDTO = try await api.get("/v1/tasks/\(edit.task.uuidString)")
            guard ownsProgress(destination), latest.id == edit.task, latest.status != "inbox",
                  latest.fmTaskNodes != nil else { throw changed }
            mergeTasks([latest])
        }
        guard let node = task(edit.task)?.actions.first(where: { $0.id == edit.id }) else { throw changed }
        if edit.alreadySaved(node) {
            if let percent = edit.percent {
                recordCheckpoint(task: edit.task, action: edit.id, percent: percent, at: edit.recordedAt)
            }
        } else {
            guard edit.canRetry(node) else { throw changed }
            try await editTree(.edit(edit.id, edit.patch), in: edit.task)
        }
        guard ownsProgress(destination), let saved = task(edit.task)?.actions.first(where: { $0.id == edit.id }),
              edit.alreadySaved(saved) else { throw changed }
        try database.removeEdit(edit)
    }

    func recordCheckpoint(task: UUID, action: UUID, percent: Int, at date: Date) {
        guard ProgressDestination.enabled, !schedulingStopped, let owner = profile?.userId,
              database.owner == nil || database.owner == owner else { return }
        do {
            var note = ProgressNote(task: task, action: action, percent: percent)
            if let previous = try database.progressNotes()[action], previous.task == task {
                note.waiting = previous.waiting
                // 訂正はその進捗時点の残り分数。同じ記録の再送時だけ引き継ぐ。
                if previous.percent == percent { note.remaining = previous.remaining }
            }
            note.reportedAt = percent > 0 ? date : nil
            try database.recordProgress(note)
        } catch { Self.logger.error("progress_checkpoint_save_failed") }
    }

    func recordCallProgress(_ items: [ReviewItem], accepting ids: [UUID]) {
        for item in items where ids.contains(item.id) {
            guard let progress = item.reportedProgress, let percent = progress.percent else { continue }
            recordCheckpoint(task: progress.task, action: progress.id, percent: percent, at: sources.now())
        }
    }

    func cachedProgressTime(_ destination: ProgressDestination) -> Date? {
        guard ownsProgress(destination), progressRead?.owner == destination.owner else { return nil }
        if let start = destination.reminder, task(start.taskID) == nil { return nil }
        return progressRead?.at
    }

    func waitingActions() -> Set<UUID> {
        guard ProgressDestination.enabled, let notes = try? database.progressNotes() else { return [] }
        return Set(notes.values.compactMap { note in
            guard note.waiting != nil, let node = task(note.task)?.pendingAction(note.id),
                  note.matches(node, in: note.task) else { return nil }
            return note.id
        })
    }

    func progressStart(_ destination: ProgressDestination, at now: Date) -> FocusTarget? {
        guard ownsProgress(destination), let start = destination.reminder, focusTracker.canStart,
              let target = focusTarget(from: start), !waitingActions().contains(target.nodeID) else { return nil }
        if let plan = currentPlan(at: now), now >= plan.windDownAt { return nil }
        if let profile, let midnight = Timestamp.date(day: Timestamp.planDay(now), calendar: Timestamp.planCalendar) {
            let minutes = Int(now.timeIntervalSince(midnight) / 60)
            guard minutes >= profile.wakeMinutes, minutes < profile.bedtimeMinutes else { return nil }
        }
        return target
    }
}
