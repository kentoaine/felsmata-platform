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
        guard let alarm = reminder(session, now: .now), !Task.isCancelled else { return }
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

    static func register() {
        let start = UNNotificationAction(identifier: startAction, title: "25分 取り組む", options: [.foreground])
        UNUserNotificationCenter.current().setNotificationCategories(
            [UNNotificationCategory(identifier: category, actions: [start], intentIdentifiers: []), EventEnd.category])
    }

    static func requestAccess() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    static let agreedBody = "決めた時間やで。そろそろ始めよか。"

    struct Start: Equatable {
        let taskID: UUID
        let nodeID: UUID?

        init(taskID: UUID, nodeID: UUID? = nil) {
            self.taskID = taskID
            self.nodeID = nodeID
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
        }

        var userInfo: [String: String] {
            var info = ["taskId": taskID.uuidString]
            info["nodeId"] = nodeID?.uuidString
            return info
        }
    }

    struct Reminder: Equatable {
        var start: Start
        var taskID: UUID { start.taskID }
        var at: Date
        var title: String
        var body: String
    }

    /// 通話で合意した開始時刻（今日以外も）を先に、残りは今日の計画の集中の始まりを、タスクごとに1件。
    static func reminders(plan: DayPlanDTO, tasks: [TaskDTO], now: Date = .now, limit: Int = 12) -> [Reminder] {
        let soon = now.addingTimeInterval(60)
        let open = tasks.filter { $0.status == "open" }
        let agreed = open.compactMap { task -> Reminder? in
            guard let at = task.plannedAt, at > soon else { return nil }
            let nodeID = Timestamp.planDay(at) == plan.date ? plan.blocks.first {
                $0.kind == "focus" && $0.taskId == task.id
            }?.stepId : nil
            return Reminder(start: Start(taskID: task.id, nodeID: nodeID), at: at, title: task.title, body: agreedBody)
        }
        let titles = Dictionary(uniqueKeysWithValues: open.map { ($0.id, $0.title) })
        var seen = Set(agreed.map(\.taskID))
        let planned = plan.blocks.compactMap { block -> Reminder? in
            guard block.kind == "focus", block.startDate > soon, let taskID = block.taskId, let title = titles[taskID],
                  seen.insert(taskID).inserted else { return nil }
            return Reminder(start: Start(taskID: taskID, nodeID: block.stepId), at: block.startDate, title: title, body: block.title)
        }
        return Array((agreed + planned).sorted { $0.at < $1.at }.prefix(limit))
    }

    static func cancelPending() async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)
    }

    static func schedule(plan: DayPlanDTO, tasks: [TaskDTO], now: Date = .now) async {
        await cancelPending()
        let center = UNUserNotificationCenter.current()
        guard await center.notificationSettings().authorizationStatus == .authorized else { return }
        for reminder in reminders(plan: plan, tasks: tasks, now: now) {
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            content.sound = .default
            content.categoryIdentifier = category
            content.userInfo = reminder.start.userInfo
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: reminder.at.timeIntervalSince(now), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: prefix + reminder.taskID.uuidString, content: content, trigger: trigger))
        }
    }

    static func start(from response: UNNotificationResponse) -> Start? {
        guard response.notification.request.content.categoryIdentifier == category else { return nil }
        return Start(userInfo: response.notification.request.content.userInfo)
    }
}
