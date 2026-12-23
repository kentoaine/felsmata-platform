import Foundation
import GRDB
import UserNotifications

struct ScheduledCalls: Decodable {
    struct Ring: Decodable {
        let at: Date
        let kind: String
    }
    let calls: [Ring]
}

struct EventEnd: Codable, FetchableRecord, PersistableRecord {
    enum Reply: String, Codable { case add, call, none, ignored }

    static let prefix = "event-end-"
    static let delay: TimeInterval = 180
    static let callDelay: TimeInterval = 600
    var id = prefix + UUID().uuidString
    let at: Date
    var reply: Reply?
    var pendingTitle: String?
    var excludedFromLearning = false

    static func times(events: [BusyInterval], calls: [ScheduledCalls.Ring], profile: ProfileDTO,
                      blocks: [LifeBlock], now: Date, calendar: Calendar = .current) -> [Date] {
        guard profile.ringsForCalls else { return [] }
        let until = now.addingTimeInterval(48 * 3600)
        let quiet = LifeBlockSchedule.occurrences(of: blocks.filter(\.blocksCalls), in: now..<until.addingTimeInterval(delay))
        let called = Set(calls.filter { $0.kind == "checkin" }.map { Int($0.at.timeIntervalSince1970 - callDelay) })
        var times = Set<Date>()
        for event in events where event.end <= until && event.end.timeIntervalSince(event.start) >= 1800 {
            let end = Int(event.end.timeIntervalSince1970)
            let at = Date(timeIntervalSince1970: Double(end) + delay)
            guard at > now, CallPlanner.awake(at: at, profile: profile, calendar: calendar), !called.contains(end),
                  !quiet.contains(where: { $0.start <= at && at < $0.end }) else { continue }
            times.insert(at)
        }
        return Array(times.sorted().prefix(24))
    }

    static var category: UNNotificationCategory {
        let add = UNTextInputNotificationAction(identifier: Reply.add.rawValue, title: "追加", options: [.authenticationRequired],
                                                textInputButtonTitle: "追加", textInputPlaceholder: "タスク")
        let call = UNNotificationAction(identifier: Reply.call.rawValue, title: "電話で話す", options: [.foreground])
        let none = UNNotificationAction(identifier: Reply.none.rawValue, title: "なし")
        return UNNotificationCategory(identifier: prefix, actions: [add, call, none], intentIdentifiers: [], options: .customDismissAction)
    }

    @discardableResult
    static func cancelPending(keeping dates: [Date] = [], database: LocalDatabase) async throws -> Set<Date> {
        guard database.owner != nil else { return [] }
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        let keep = try await database.queue.read { db in
            try EventEnd.filter(pending.contains(Column("id")) && dates.contains(Column("at"))).fetchAll(db)
        }
        let retained = Set(keep.map(\.id))
        let ids = pending.filter { !retained.contains($0) }
        center.removePendingNotificationRequests(withIdentifiers: ids)
        _ = try await database.queue.write { db in try EventEnd.filter(ids.contains(Column("id")) && Column("reply") == nil).deleteAll(db) }
        return Set(keep.map(\.at))
    }

    static func schedule(_ dates: [Date], database: LocalDatabase) async throws {
        guard let owner = database.owner else { return }
        let center = UNUserNotificationCenter.current()
        let allowed = await ReminderAccess.canDeliver()
        let kept = try await cancelPending(keeping: allowed ? dates : [], database: database)
        guard allowed else { return }
        let content = UNMutableNotificationContent()
        content.body = "タスクは出ましたか？"
        content.categoryIdentifier = prefix
        content.userInfo = ["owner": owner.uuidString]
        content.sound = .default
        for at in dates where !kept.contains(at) {
            let row = EventEnd(at: at)
            let interval = at.timeIntervalSinceNow
            guard interval > 0 else { continue }
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
            try await database.queue.write { db in try row.insert(db) }
            do {
                try await center.add(UNNotificationRequest(identifier: row.id, content: content, trigger: trigger))
            } catch {
                _ = try await database.queue.write { db in try row.delete(db) }
                throw error
            }
        }
    }

    func outcome(now: Date) -> Reply? {
        guard !excludedFromLearning else { return nil }
        return reply ?? (now.timeIntervalSince(at) >= 1800 ? .ignored : nil)
    }

    static func requestsSuggestion(reply: Reply, opened: Bool) -> Bool {
        reply == .add || reply == .call || (reply == .ignored && opened)
    }

    static func history(in database: LocalDatabase, now: Date) throws -> [EventEnd] {
        try database.queue.read { db in
            try EventEnd.filter(Column("at") <= now).order(Column("at").desc).limit(400).fetchAll(db)
        }
    }

    static func respond(id: String, reply: Reply, text: String?, database: LocalDatabase) throws -> Bool {
        try database.queue.write { db in
            guard var row = try EventEnd.fetchOne(db, key: id), row.reply == nil, row.pendingTitle == nil else { return false }
            let title = text?.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: 120)
            if reply == .add {
                guard let title, !title.isEmpty else { return false }
                row.pendingTitle = title
            }
            row.reply = reply
            row.excludedFromLearning = false
            try row.update(db)
            return true
        }
    }

    static func pending(in database: LocalDatabase) throws -> [EventEnd] {
        try database.queue.read { db in
            try EventEnd.filter(Column("pendingTitle") != nil)
                .order(Column("at")).fetchAll(db)
        }
    }
}

extension AppModel {
    func respondToEvent(id: String, owner: UUID, reply: EventEnd.Reply, text: String?, opened: Bool = false) async {
        do {
            let active = store?.database.owner == owner ? store : nil
            let db = try active?.database ?? LocalDatabase.onDevice(owner: owner)
            guard try EventEnd.respond(id: id, reply: reply, text: text, database: db) else { return }
            guard let store = await readyStore(), store.database.owner == owner else { return }
            if reply == .call { store.startCall() }
            async let suggestion: Void = store.suggestAfterReply(id: id, reply: reply, opened: opened)
            if reply == .add { await store.sendEventTasks() }
            await store.scheduleCalls(now: .now)
            await suggestion
        } catch {
            Store.logger.error("event_reply_failed")
        }
    }
}

extension Store {
    func suggestAfterReply(id: String, reply: EventEnd.Reply, opened: Bool) async {
        guard let at = try? await database.queue.read({ db in try EventEnd.fetchOne(db, key: id)?.at }) else { return }
        let end = at.addingTimeInterval(-EventEnd.delay)
        guard EventEnd.requestsSuggestion(reply: reply, opened: opened) else {
            _ = placeSuggestions.claimEvent(end)
            return
        }
        do { try await loadProfileIfNeeded() } catch { return }
        await suggestHere(.eventEnded, now: .now, eventEnd: end)
    }
}
