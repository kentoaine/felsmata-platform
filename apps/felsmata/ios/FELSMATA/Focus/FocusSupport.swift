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

/// 計画した集中の開始時刻に通知を出す。通知か、その「取り組む」から 1 回のタップで集中を始められる。
enum FocusReminders {
    static let category = "FOCUS"
    static let startAction = "FOCUS_START"
    private static let prefix = "focus-"
    @MainActor private static var writing: Task<Void, Never>?

    static var categories: Set<UNNotificationCategory> {
        let start = UNNotificationAction(identifier: startAction, title: "取り組む", options: [.foreground])
        return [UNNotificationCategory(identifier: category, actions: [start], intentIdentifiers: []),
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
    }

    struct Reminder: Equatable {
        var start: Start
        var taskID: UUID { start.taskID }
        var at: Date
        var title: String
        var body: String
        var agreed = false
    }

    static func reminders(plan: DayPlanDTO?, tasks: [TaskDTO], now: Date = .now, limit: Int = 12,
                          reminded: Set<UUID> = [], focusing: Bool = false) -> [Reminder] {
        guard limit > 0 else { return [] }
        let blocks = plan?.blocks ?? []
        let open = tasks.filter { $0.status == "open" }
        let agreed = open.compactMap { task -> Reminder? in
            guard let at = task.plannedAt, at > now else { return nil }
            let block = Timestamp.planDay(at) == plan?.date ? blocks.first {
                $0.kind == "focus" && $0.taskId == task.id
            } : nil
            return Reminder(start: Start(taskID: task.id, nodeID: block?.stepId, minutes: block?.minutes), at: at, title: task.title,
                            body: agreedBody, agreed: true)
        }.sorted { $0.at < $1.at }
        let titles = Dictionary(uniqueKeysWithValues: open.map { ($0.id, $0.title) })
        var seen = reminded.union(agreed.map(\.taskID))
        let planned = blocks.sorted { $0.start < $1.start }.compactMap { block -> Reminder? in
            guard block.kind == "focus", block.endDate > now, block.end > block.start,
                  let taskID = block.taskId, let title = titles[taskID],
                  !(focusing && block.startDate <= now),
                  seen.insert(taskID).inserted else { return nil }
            let action = TaskCopy.timed(block.title, minutes: block.minutes)
            let body = block.startDate <= now ? "今から始められます。\(action)" : action
            return Reminder(start: Start(taskID: taskID, nodeID: block.stepId, minutes: block.minutes), at: max(now, block.startDate), title: title, body: body)
        }
        return (agreed + planned).prefix(limit).sorted { $0.at < $1.at }
    }

    static func elapsed(_ reservations: [String: Date], now: Date) -> [String: Date] {
        let today = Timestamp.planDay(now)
        return reservations.filter { $0.value <= now && Timestamp.planDay($0.value) == today }
    }

    private static func historyKey(_ owner: UUID) -> String { "focus.reminders.\(owner.uuidString)" }

    static func withdraw(_ taskID: UUID) {
        let ids = [prefix + taskID.uuidString]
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
        let open = Set(tasks.filter { $0.status == "open" && $0.plannedAt == nil }.map(\.id))
        return pending.compactMap { request in
            let info = request.content.userInfo
            guard request.content.categoryIdentifier == category, info["agreed"] as? Bool != true,
                  let start = Start(userInfo: info), open.contains(start.taskID) else { return nil }
            return start.taskID
        }
    }

    @MainActor private static func replace(plan: DayPlanDTO?, tasks: [TaskDTO], owner: UUID, focusing: Bool) async {
        let center = UNUserNotificationCenter.current()
        let allowed = await ReminderAccess.canDeliver()
        let pending = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(prefix) }
        guard !Task.isCancelled else { return }
        let key = historyKey(owner)
        let now = Date.now
        let previous = UserDefaults.standard.dictionary(forKey: key) as? [String: Date] ?? [:]
        var reservations = elapsed(previous, now: now)
        let reminded = Set(reservations.keys.compactMap(UUID.init(uuidString:)))
        let next = allowed ? reminders(plan: plan, tasks: tasks, now: now, reminded: reminded, focusing: focusing) : []
        var keep = Set(next.map { prefix + $0.taskID.uuidString })
        if allowed, plan == nil {
            for taskID in retainedSuggestions(pending, tasks: tasks) {
                keep.insert(prefix + taskID.uuidString)
                reservations[taskID.uuidString] = previous[taskID.uuidString]
            }
        }
        center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter { !keep.contains($0) })
        defer { UserDefaults.standard.set(reservations, forKey: key) }
        for reminder in next {
            guard !Task.isCancelled else { return }
            do {
                try await center.add(request(for: reminder))
                reservations[reminder.taskID.uuidString] = reminder.at
            } catch {
                Store.logger.error("focus_reminder_schedule_failed")
            }
        }
    }

    static func request(for reminder: Reminder, now: Date = .now) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = reminder.title
        content.body = reminder.body
        content.sound = .default
        content.categoryIdentifier = category
        content.userInfo = reminder.start.userInfo
        if reminder.agreed { content.userInfo["agreed"] = true }
        let interval = reminder.at.timeIntervalSince(now)
        let trigger = interval > 0 ? UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false) : nil
        return UNNotificationRequest(identifier: prefix + reminder.taskID.uuidString, content: content, trigger: trigger)
    }

    static func start(from response: UNNotificationResponse) -> Start? {
        guard response.notification.request.content.categoryIdentifier == category else { return nil }
        return Start(userInfo: response.notification.request.content.userInfo)
    }
}
