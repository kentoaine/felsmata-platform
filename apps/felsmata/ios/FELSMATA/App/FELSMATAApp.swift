import Combine
import EventKit
import SwiftUI
import UserNotifications

@main
struct FELSMATAApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase
    private let dayChanges = NotificationCenter.default.publisher(for: .NSCalendarDayChanged)

    var body: some Scene {
        WindowGroup {
            AppRoot()
                .environment(delegate.model)
                .environment(delegate.model.auth)
                .preferredColorScheme(.dark)
                .tint(Theme.action)
                .onOpenURL { delegate.model.auth.handle($0) }
                .onReceive(NotificationCenter.default.publisher(for: .EKEventStoreChanged)) { _ in
                    Task {
                        if scenePhase == .background { _ = await delegate.model.syncSchedule() }
                        else { await delegate.model.store?.calendarChanged() }
                    }
                }
                .onReceive(dayChanges) { _ in
                    if scenePhase != .background { Task { await delegate.model.refresh(.dayChanged) } }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await delegate.model.becameActive() } }
                    if phase == .background { delegate.model.requestScheduleRefresh() }
                }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    @MainActor let model = AppModel()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let notifications = UNUserNotificationCenter.current()
        notifications.delegate = self
        notifications.setNotificationCategories(FocusReminders.categories)
        CompleteFocusIntent.complete = { [weak model] id, at in
            await model?.readyStore()?.completeFromLockScreen(id: id, at: at)
        }
        ScheduleRefresh.register(model)
        model.listenForCalls()
        Task { @MainActor in await model.start() }
        return true
    }
}
