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
            [UNNotificationCategory(identifier: category, actions: [start], intentIdentifiers: [])])
    }

    static func requestAccess() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    static func schedule(plan: DayPlanDTO, taskTitles: [UUID: String], now: Date = .now) async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)
        guard await center.notificationSettings().authorizationStatus == .authorized else { return }
        var seen = Set<UUID>()
        for block in plan.blocks where block.kind == "focus" && block.startDate > now.addingTimeInterval(60) {
            guard let taskID = block.taskId, seen.insert(taskID).inserted, seen.count <= 8 else { continue }
            let content = UNMutableNotificationContent()
            content.title = taskTitles[taskID] ?? block.title
            content.body = block.title
            content.sound = .default
            content.categoryIdentifier = category
            content.userInfo = ["taskId": taskID.uuidString]
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: block.startDate.timeIntervalSince(now), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: prefix + taskID.uuidString, content: content, trigger: trigger))
        }
    }

    static func taskID(from response: UNNotificationResponse) -> UUID? {
        guard response.notification.request.content.categoryIdentifier == category else { return nil }
        return (response.notification.request.content.userInfo["taskId"] as? String).flatMap(UUID.init(uuidString:))
    }
}
