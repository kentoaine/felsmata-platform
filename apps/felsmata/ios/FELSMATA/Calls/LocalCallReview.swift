import Foundation
import GRDB

struct LocalCallReview: Codable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "localCallReview"
    let id: UUID
    let at: Date
    let kind: String
    let items: [CallItemDTO]
}

extension Store {
    var serverReviews: [PendingReview] {
        pendingReviews.compactMap { pending in
            let remote = pending.items.filter { ReviewItem($0)?.localBlock == nil }
            return remote.isEmpty ? nil : PendingReview(call: pending.call, items: remote)
        }
    }

    func keepCallResult(_ result: CallFinishResponse, reviewed: [ReviewItem], at: Date) -> PendingReview? {
        let now = sources.now()
        if let date = result.quietPlanDate, !schedulingStopped, date == Timestamp.day(now) || date == Timestamp.planDay(now) {
            callPrompts.setQuiet(true, at: now)
        }
        let call = result.call
        let valid = Set(reviewed.map(\.id))
        let items = result.items.filter { $0.callId == call.id && valid.contains($0.id) }
        let localIDs = Set(reviewed.filter { $0.localBlock != nil }.map(\.id))
        let local = items.filter { localIDs.contains($0.id) }
        if !local.isEmpty {
            let row = LocalCallReview(id: call.id, at: at, kind: call.kind, items: local)
            do { try database.queue.write { db in try row.save(db) } }
            catch { Self.logger.error("local_review_save_failed") }
        }
        return items.isEmpty ? nil : PendingReview(call: call, items: items)
    }

    func includingLocalReviews(in pending: [PendingReview]) -> [PendingReview] {
        var calls = pending
        do {
            let rows = try database.queue.read { db in try LocalCallReview.order(Column("at").desc).fetchAll(db) }
            for row in rows {
                if let index = calls.firstIndex(where: { $0.call.id == row.id }) {
                    let ids = Set(calls[index].items.map(\.id))
                    calls[index].items += row.items.filter { !ids.contains($0.id) }
                } else {
                    let call = CallDTO(id: row.id, kind: row.kind, startedAt: row.at, endedAt: row.at, summary: "")
                    calls.append(PendingReview(call: call, items: row.items))
                }
            }
        } catch { Self.logger.error("local_review_read_failed") }
        return calls
    }

    func removeLocalReview(_ id: UUID) {
        do {
            _ = try database.queue.write { db in try LocalCallReview.deleteOne(db, key: id) }
            pendingReviews.removeAll { $0.call.id == id }
        } catch { Self.logger.error("local_review_remove_failed") }
    }
}
