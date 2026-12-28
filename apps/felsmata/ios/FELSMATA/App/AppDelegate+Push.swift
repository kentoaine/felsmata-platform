import BackgroundTasks
import UIKit
import UserNotifications

/// 開くと通話が始まる通知。取りかかりの確認だけは、どの行動の話かを一緒に受け取る。
struct CallAlert: Equatable {
    let kind: CallKind
    let subject: CallInvitation?

    init?(userInfo: [AnyHashable: Any], action: String) {
        guard action == UNNotificationDefaultActionIdentifier,
              let value = userInfo["callKind"] as? String, let kind = CallKind(rawValue: value) else { return nil }
        switch kind {
        case .morning, .evening, .intake: subject = nil
        case .nudge:
            func id(_ key: String) -> UUID? { (userInfo[key] as? String).flatMap(UUID.init(uuidString:)) }
            subject = CallInvitation(startingAction: id("actionId"), of: id("taskId"))
        case .manual, .checkin: return nil
        }
        self.kind = kind
    }
}

extension AppDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        model.updatePushToken(deviceToken.pushToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Store.logger.error("push_registration_failed")
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        guard let aps = userInfo["aps"] as? [String: Any], aps["content-available"] as? Int == 1 else {
            completionHandler(.noData)
            return
        }
        Task { @MainActor in completionHandler(await model.syncSchedule()) }
    }
}

extension AppModel {
    func syncSchedule(resumeRecordings: (@MainActor () async -> Void)? = nil) async -> UIBackgroundFetchResult {
        await BackgroundSync.run(resumeRecordings: resumeRecordings) { [weak self] in await self?.readyStore() }
    }

    func requestScheduleRefresh() {
        guard case .signedIn(let user) = auth.state, user.id == storeOwner, let store, !store.schedulingStopped else { return }
        let request = BGAppRefreshTaskRequest(identifier: ScheduleRefresh.identifier)
        request.earliestBeginDate = ScheduleRefresh.next(after: .now, profile: store.profile)
        do { try BGTaskScheduler.shared.submit(request) }
        catch { Store.logger.error("schedule_refresh_request_failed") }
    }
}

enum ScheduleRefresh {
    static let identifier = "com.felsmata.app.schedule-refresh"

    static func next(after now: Date, profile: ProfileDTO?, calendar: Calendar = .current) -> Date {
        let periodic = now.addingTimeInterval(4 * 3600)
        let beforeMorning = (profile?.morningCallMinutes ?? profile?.wakeMinutes ?? 6 * 60) - 60
        let time = DateComponents(hour: beforeMorning / 60, minute: beforeMorning % 60)
        let morning = calendar.nextDate(after: now, matching: time, matchingPolicy: .nextTime)
        return min(periodic, morning ?? periodic)
    }

    @MainActor static func register(_ model: AppModel) {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            guard let refresh = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            let work = Task { @MainActor in
                let result = await model.syncSchedule { await WatchLink.shared.resumePendingAndWait() }
                model.requestScheduleRefresh()
                refresh.setTaskCompleted(success: !Task.isCancelled && result != .failed)
            }
            refresh.expirationHandler = { work.cancel() }
        }
    }

    static func cancel() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    }
}
