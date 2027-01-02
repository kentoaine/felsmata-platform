import ActivityKit
import Foundation
import UserNotifications
#if FELSMATA_SCREEN_TIME
import FamilyControls
import ManagedSettings
#endif

/// 集中のあいだ、選んでおいたアプリを開けなくする。スクリーンタイムの許可がある端末でだけ働く。
@MainActor
enum FocusShield {
    private static let selectionKey = "focusShieldSelection"

    #if FELSMATA_SCREEN_TIME
    static let isSupported = true

    static var selection: FamilyActivitySelection {
        get {
            UserDefaults.standard.data(forKey: selectionKey)
                .flatMap { try? JSONDecoder().decode(FamilyActivitySelection.self, from: $0) } ?? FamilyActivitySelection()
        }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: selectionKey) }
    }

    static var isAuthorized: Bool { AuthorizationCenter.shared.authorizationStatus == .approved }

    static var isOn: Bool {
        let chosen = selection
        return isAuthorized && !(chosen.applicationTokens.isEmpty && chosen.categoryTokens.isEmpty && chosen.webDomainTokens.isEmpty)
    }

    static func requestAccess() async -> Bool {
        (try? await AuthorizationCenter.shared.requestAuthorization(for: .individual)) != nil && isAuthorized
    }

    static func start() {
        guard isOn else { return }
        let chosen = selection
        let store = ManagedSettingsStore()
        store.shield.applications = chosen.applicationTokens.isEmpty ? nil : chosen.applicationTokens
        store.shield.applicationCategories = chosen.categoryTokens.isEmpty ? nil : .specific(chosen.categoryTokens)
        store.shield.webDomains = chosen.webDomainTokens.isEmpty ? nil : chosen.webDomainTokens
    }

    static func stop() {
        ManagedSettingsStore().clearAllSettings()
    }
    #else
    static let isSupported = false
    static let isOn = false
    static func start() {}
    static func stop() {}
    #endif
}

@MainActor
enum FocusLiveActivity {
    static func canUpdate(_ state: ActivityState) -> Bool {
        state == .active || state == .stale
    }

    static func sync(_ session: FocusSessionLog.Session?, task: String, action: String) async {
        let activities = Activity<FocusActivityAttributes>.activities
        let visible = session.flatMap { value in
            value.phase == .working || value.phase == .paused || value.phase == .resting ? value : nil
        }
        for activity in activities where activity.attributes.sessionID != visible?.id.uuidString && canUpdate(activity.activityState) {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        guard let visible, !Task.isCancelled, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let state = FocusActivityAttributes.ContentState(
            endsAt: visible.deadline ?? visible.focusUntil,
            pausedSecondsLeft: visible.phase == .paused ? visible.remaining(at: .now) : nil,
            resting: visible.phase == .resting)
        let content = ActivityContent(state: state, staleDate: visible.deadline)
        if let current = activities.first(where: { $0.attributes.sessionID == visible.id.uuidString && canUpdate($0.activityState) }) {
            await current.update(content)
        } else if !action.isEmpty {
            let attributes = FocusActivityAttributes(sessionID: visible.id.uuidString, taskTitle: task, actionTitle: action)
            do {
                _ = try Activity.request(attributes: attributes, content: content)
            } catch {
                Store.logger.error("focus_live_activity_unavailable")
            }
        }
    }
}

enum FocusAlarm {
    static let identifier = "timer.deadline"

    static func reminder(_ session: FocusSessionLog.Session?, now: Date) -> (date: Date, title: String)? {
        guard let session, let deadline = session.deadline, deadline > now else { return nil }
        return (deadline, session.phase == .resting ? TaskCopy.breakEnded : TaskCopy.timerEnded)
    }

    @MainActor static func sync(_ session: FocusSessionLog.Session?) async {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
        guard let alarm = reminder(session, now: .now), await ReminderAccess.canDeliver(), !Task.isCancelled else { return }
        let content = UNMutableNotificationContent()
        content.title = alarm.title
        content.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, alarm.date.timeIntervalSinceNow), repeats: false)
        do {
            try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: trigger))
        } catch {
            Store.logger.error("focus_alarm_unavailable")
        }
    }
}

enum FocusReminders {
    static let category = "FOCUS"
    static let startAction = "FOCUS_START"
    static let callAction = "FOCUS_CALL"
    static let declineAction = "FOCUS_DECLINE"
    private static let prefix = "focus-"
    private static let lateStartGrace: TimeInterval = 2 * 60
    @MainActor private static var writing: Task<Void, Never>?

    static var categories: Set<UNNotificationCategory> {
        let start = UNNotificationAction(identifier: startAction, title: "始める", options: [.foreground])
        let call = UNNotificationAction(identifier: callAction, title: "電話で相談", options: [.foreground])
        let decline = UNNotificationAction(identifier: declineAction, title: "今はしない", options: [.foreground])
        return [UNNotificationCategory(identifier: category, actions: [start, call, decline], intentIdentifiers: []),
                EventEnd.category, PlaceSuggestion.category]
    }

    static let agreedBody = "決めとった時間やね。そろそろ始めよか。"

    struct Start: Equatable {
        let taskID: UUID
        let nodeID: UUID?
        let minutes: Int?

        init(taskID: UUID, nodeID: UUID? = nil, minutes: Int? = nil) {
            self.taskID = taskID
            self.nodeID = nodeID
            self.minutes = minutes
        }

        init?(userInfo: [AnyHashable: Any]) {
            guard let raw = userInfo["taskId"] as? String, let id = UUID(uuidString: raw) else { return nil }
            taskID = id
            if let node = userInfo["nodeId"] {
                guard let rawNode = node as? String, let parsed = UUID(uuidString: rawNode) else { return nil }
                nodeID = parsed
            } else {
                nodeID = nil
            }
            minutes = (userInfo["minutes"] as? String).flatMap { Int($0) }
        }

        var userInfo: [String: String] {
            var info = ["taskId": taskID.uuidString]
            info["nodeId"] = nodeID?.uuidString
            info["minutes"] = minutes.map(String.init)
            return info
        }

        var key: UUID { nodeID ?? taskID }
        var identifier: String { prefix + taskID.uuidString + (nodeID.map { "-" + $0.uuidString } ?? "") }
    }

    struct Reminder: Equatable {
        var start: Start
        var taskID: UUID { start.taskID }
        var at: Date
        var title: String
        var body: String
        var agreed = false

        var reservationKey: String { reservation(start.key, at: at) }
    }

    private static func reservation(_ id: UUID, at date: Date) -> String {
        "\(id.uuidString)@\(Timestamp.format(date))"
    }

    private static func pendingActions(in tasks: [TaskDTO]) -> [UUID: Set<UUID>] {
        Dictionary(uniqueKeysWithValues: tasks.compactMap { task -> (UUID, Set<UUID>)? in
            guard let nodes = task.fmTaskNodes else { return nil }
            return (task.id, Set(TaskTree(nodes).actions.filter { !$0.done }.map(\.id)))
        })
    }

    static func reminders(plan: DayPlanDTO?, tasks: [TaskDTO], now: Date = .now, limit: Int = 12,
                          reminded: Set<String> = [], focusing: Bool = false) -> [Reminder] {
        guard !focusing, limit > 0 else { return [] }
        let open = tasks.filter { $0.status == "open" }
        let pending = pendingActions(in: open)
        let blocks = (plan?.blocks ?? []).filter { block in
            guard block.kind == "focus", block.end > block.start, let taskID = block.taskId else { return false }
            guard let id = block.stepId, let actions = pending[taskID] else { return true }
            return actions.contains(id)
        }.sorted { $0.start < $1.start }
        let agreed = open.compactMap { task -> Reminder? in
            guard let at = task.plannedAt, at > now else { return nil }
            let block = Timestamp.planDay(at) == plan?.date ? blocks.first { $0.taskId == task.id } : nil
            let body = block.map { TaskCopy.timed($0.title, minutes: $0.minutes) } ?? agreedBody
            return Reminder(start: Start(taskID: task.id, nodeID: block?.stepId, minutes: block?.minutes),
                            at: at, title: task.title, body: body, agreed: true)
        }.sorted { $0.at < $1.at }
        let titles = Dictionary(uniqueKeysWithValues: open.map { ($0.id, $0.title) })
        var seen = Set(agreed.map(\.start.key))
        let unlinked = Set(agreed.filter { $0.start.nodeID == nil }.map(\.taskID))
        let planned = blocks.compactMap { block -> Reminder? in
            guard block.endDate > now, now.timeIntervalSince(block.startDate) <= lateStartGrace,
                  let taskID = block.taskId, let title = titles[taskID],
                  !unlinked.contains(taskID), seen.insert(block.stepId ?? taskID).inserted,
                  !reminded.contains(reservation(taskID, at: block.startDate)),
                  !reminded.contains(reservation(block.stepId ?? taskID, at: block.startDate)) else { return nil }
            let action = TaskCopy.timed(block.title, minutes: block.minutes)
            let body = block.startDate <= now ? "今から始められます。\(action)" : action
            return Reminder(start: Start(taskID: taskID, nodeID: block.stepId, minutes: block.minutes),
                            at: block.startDate, title: title, body: body)
        }
        return (agreed + planned).prefix(limit).sorted { $0.at < $1.at }
    }

    static func elapsed(_ reservations: [String: Date], now: Date) -> [String: Date] {
        let today = Timestamp.planDay(now)
        return reservations.filter { $0.value <= now && Timestamp.planDay($0.value) == today }
    }

    private static func historyKey(_ owner: UUID) -> String { "focus.reminders.\(owner.uuidString)" }

    static func withdraw(_ taskID: UUID, actions: [UUID]) {
        let ids = [prefix + taskID.uuidString] + actions.map { Start(taskID: taskID, nodeID: $0).identifier }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: ids)
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }

    @MainActor static func cancelPending(owner: UUID?) async {
        writing?.cancel()
        await writing?.value
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)
        let delivered = await center.deliveredNotifications().map(\.request.identifier).filter { $0.hasPrefix(prefix) }
        center.removeDeliveredNotifications(withIdentifiers: delivered)
        if let owner { UserDefaults.standard.removeObject(forKey: historyKey(owner)) }
    }

    @MainActor static func schedule(plan: DayPlanDTO?, tasks: [TaskDTO], owner: UUID, focusing: Bool) async {
        let previous = writing
        previous?.cancel()
        let write = Task {
            await previous?.value
            guard !Task.isCancelled else { return }
            await replace(plan: plan, tasks: tasks, owner: owner, focusing: focusing)
        }
        writing = write
        await withTaskCancellationHandler { await write.value } onCancel: { write.cancel() }
        if writing == write { writing = nil }
    }

    static func retainedSuggestions(_ pending: [UNNotificationRequest], tasks: [TaskDTO]) -> [UUID] {
        let available = tasks.filter { $0.status == "open" && $0.plannedAt == nil }
        let open = Set(available.map(\.id))
        let actions = pendingActions(in: available)
        return pending.compactMap { request in
            let info = request.content.userInfo
            guard request.content.categoryIdentifier == category, info["agreed"] as? Bool != true,
                  let start = Start(userInfo: info), open.contains(start.taskID) else { return nil }
            if let node = start.nodeID, actions[start.taskID]?.contains(node) == false { return nil }
            return start.key
        }
    }

    @MainActor private static func replace(plan: DayPlanDTO?, tasks: [TaskDTO], owner: UUID, focusing: Bool) async {
        let center = UNUserNotificationCenter.current()
        let allowed = await ReminderAccess.canDeliver()
        let pending = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(prefix) }
        guard !Task.isCancelled else { return }
        await replace(plan: plan, tasks: tasks, owner: owner, focusing: focusing, now: .now, allowed: allowed,
                      pending: pending, remove: center.removePendingNotificationRequests, add: { try await center.add($0) })
    }

    @MainActor static func replace(plan: DayPlanDTO?, tasks: [TaskDTO], owner: UUID, focusing: Bool,
                                   now: Date, allowed: Bool, pending: [UNNotificationRequest],
                                   remove: ([String]) -> Void, add: (UNNotificationRequest) async throws -> Void) async {
        let key = historyKey(owner)
        let previous = UserDefaults.standard.dictionary(forKey: key) as? [String: Date] ?? [:]
        var reservations = elapsed(previous, now: now)
        let reminded = Set(reservations.map { key, date in
            UUID(uuidString: key).map { reservation($0, at: date) } ?? key
        })
        let mute = MorningMute.read(owner, at: now)
        let next = allowed ? reminders(plan: plan, tasks: tasks, now: now, reminded: reminded, focusing: focusing).filter {
            Timestamp.planDay($0.at) != mute.date || !mute.contains($0.taskID, $0.start.nodeID)
        } : []
        let retained = allowed && !focusing && plan == nil ? Set(retainedSuggestions(pending.filter {
            guard let start = Start(userInfo: $0.content.userInfo) else { return false }
            return !mute.contains(start.taskID, start.nodeID)
        }, tasks: tasks)) : []
        for request in pending {
            guard let start = Start(userInfo: request.content.userInfo), retained.contains(start.key),
                  belongs(request, to: owner) else { continue }
            let saved = request.content.userInfo["reservation"] as? String ?? start.key.uuidString
            reservations[saved] = previous[saved]
        }
        let retired = obsolete(pending, replacingWith: next, retaining: retained, owner: owner)
        remove(retired)
        defer { UserDefaults.standard.set(reservations, forKey: key) }
        for reminder in next {
            guard !Task.isCancelled else { return }
            do {
                try await add(request(for: reminder, now: now, owner: owner))
                reservations[reminder.reservationKey] = reminder.at
            } catch {
                remove([reminder.start.identifier])
                Store.logger.error("focus_reminder_schedule_failed")
            }
        }
    }

    static func obsolete(_ pending: [UNNotificationRequest], replacingWith next: [Reminder],
                         retaining retained: Set<UUID>, owner: UUID) -> [String] {
        let keep = Set(next.map(\.start.identifier))
        return pending.compactMap { request in
            guard request.identifier.hasPrefix(prefix), !keep.contains(request.identifier) else { return nil }
            if belongs(request, to: owner), let start = Start(userInfo: request.content.userInfo),
               retained.contains(start.key) { return nil }
            return request.identifier
        }
    }

    static func request(for reminder: Reminder, now: Date = .now, owner: UUID? = nil) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = TaskCopy.publicAction(reminder.title, fallback: "次の行動")
        content.body = TaskCopy.publicAction(reminder.body, fallback: "最初の一歩を確認しましょう。")
        content.sound = .default
        content.categoryIdentifier = category
        content.userInfo = reminder.start.userInfo
        content.userInfo["reservation"] = reminder.reservationKey
        content.userInfo["owner"] = owner?.uuidString
        if reminder.agreed { content.userInfo["agreed"] = true }
        let interval = reminder.at.timeIntervalSince(now)
        let trigger = interval > 0 ? UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false) : nil
        return UNNotificationRequest(identifier: reminder.start.identifier, content: content, trigger: trigger)
    }

    private static func belongs(_ request: UNNotificationRequest, to owner: UUID?) -> Bool {
        guard let value = request.content.userInfo["owner"] else { return true }
        guard let owner, let raw = value as? String else { return false }
        return UUID(uuidString: raw) == owner
    }

    enum Intent: Equatable { case start(Start), call(Start), decline(Start) }

    static func intent(for request: UNNotificationRequest, action: String, owner: UUID?) -> Intent? {
        guard request.content.categoryIdentifier == category, belongs(request, to: owner),
              let start = Start(userInfo: request.content.userInfo) else { return nil }
        switch action {
        case startAction, UNNotificationDefaultActionIdentifier: return .start(start)
        case callAction: return .call(start)
        case declineAction: return .decline(start)
        default: return nil
        }
    }
}
