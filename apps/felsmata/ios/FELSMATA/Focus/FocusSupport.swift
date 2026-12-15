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

/// ロック画面とDynamic Islandに、集中の残り時間を出す。
@MainActor
enum FocusLiveActivity {
    static func start(task: String, step: String, endsAt: Date) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let state = FocusActivityAttributes.ContentState(endsAt: endsAt, pausedSecondsLeft: nil)
        if let current = Activity<FocusActivityAttributes>.activities.first {
            Task { await current.update(ActivityContent(state: state, staleDate: endsAt)) }
            return
        }
        _ = try? Activity.request(attributes: FocusActivityAttributes(taskTitle: task, stepTitle: step),
                                  content: ActivityContent(state: state, staleDate: endsAt))
    }

    static func pause(secondsLeft: Int) {
        guard let current = Activity<FocusActivityAttributes>.activities.first else { return }
        let state = FocusActivityAttributes.ContentState(endsAt: .now, pausedSecondsLeft: secondsLeft)
        Task { await current.update(ActivityContent(state: state, staleDate: nil)) }
    }

    static func end() {
        for activity in Activity<FocusActivityAttributes>.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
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

    static let agreedBody = "決めた時間やで。5分たっても始めてなかったら電話するな。"

    struct Reminder: Equatable {
        var taskID: UUID
        var at: Date
        var title: String
        var body: String
    }

    /// 通話で合意した開始時刻（今日以外も）を先に、残りは今日の計画の集中の始まりを、タスクごとに1件。
    static func reminders(plan: DayPlanDTO, tasks: [TaskDTO], now: Date = .now, limit: Int = 12) -> [Reminder] {
        let soon = now.addingTimeInterval(60)
        let open = tasks.filter { $0.status == "open" }
        let agreed = open.compactMap { task in
            task.plannedAt.flatMap { $0 > soon ? Reminder(taskID: task.id, at: $0, title: task.title, body: agreedBody) : nil }
        }
        let titles = Dictionary(uniqueKeysWithValues: open.map { ($0.id, $0.title) })
        var seen = Set(agreed.map(\.taskID))
        let planned = plan.blocks.compactMap { block -> Reminder? in
            guard block.kind == "focus", block.startDate > soon, let taskID = block.taskId, let title = titles[taskID],
                  seen.insert(taskID).inserted else { return nil }
            return Reminder(taskID: taskID, at: block.startDate, title: title, body: block.title)
        }
        return Array((agreed + planned).sorted { $0.at < $1.at }.prefix(limit))
    }

    static func schedule(plan: DayPlanDTO, tasks: [TaskDTO], now: Date = .now) async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)
        guard await center.notificationSettings().authorizationStatus == .authorized else { return }
        for reminder in reminders(plan: plan, tasks: tasks, now: now) {
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            content.sound = .default
            content.categoryIdentifier = category
            content.userInfo = ["taskId": reminder.taskID.uuidString]
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: reminder.at.timeIntervalSince(now), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: prefix + reminder.taskID.uuidString, content: content, trigger: trigger))
        }
    }

    static func taskID(from response: UNNotificationResponse) -> UUID? {
        guard response.notification.request.content.categoryIdentifier == category else { return nil }
        return (response.notification.request.content.userInfo["taskId"] as? String).flatMap(UUID.init(uuidString:))
    }
}
