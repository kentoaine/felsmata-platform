import Foundation
import Observation
import UserNotifications

extension UNAuthorizationStatus {
    var canDeliverReminders: Bool {
        switch self {
        case .authorized, .provisional, .ephemeral: true
        case .denied, .notDetermined: false
        @unknown default: false
        }
    }

    var reminderStatus: String {
        switch self {
        case .notDetermined: "未設定"
        case .denied: "オフ"
        case .authorized: "許可済み"
        case .provisional: "静かに配信"
        case .ephemeral: "一時的に許可"
        @unknown default: "設定を確認"
        }
    }
}

/// 許可は端末単位。初回設定を見送っても、時刻を決めたときに一度だけ尋ねる。
@MainActor
@Observable
final class ReminderAccess {
    enum Intent { case check, request, plannedTask }

    private let read: () async -> UNAuthorizationStatus
    private let request: () async throws -> Bool
    private let defaults: UserDefaults
    private static let promptKey = "reminders.askedForPlannedTask"
    @ObservationIgnored private var revision = 0
    private(set) var status: UNAuthorizationStatus?
    private(set) var requesting = false
    private(set) var requestFailed = false

    nonisolated static func currentStatus() async -> UNAuthorizationStatus {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    nonisolated static func canDeliver() async -> Bool {
        await currentStatus().canDeliverReminders
    }

    init(defaults: UserDefaults = .standard,
         read: @escaping () async -> UNAuthorizationStatus = ReminderAccess.currentStatus,
         request: @escaping () async throws -> Bool = { try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) }) {
        self.defaults = defaults
        self.read = read
        self.request = request
    }

    /// ダイアログからの復帰と設定アプリからの復帰が重なっても、許可への変化を一度だけ返す。
    func update(_ intent: Intent) async -> Bool {
        guard !requesting else { return false }
        revision += 1
        let reading = revision
        if intent != .check { requesting = true }
        defer { if intent != .check { requesting = false } }
        let current = await read()
        guard reading == revision, !Task.isCancelled else { return false }
        let previous = status ?? current
        status = current
        if current != .notDetermined { requestFailed = false }
        if current == .notDetermined, intent != .check {
            if intent == .plannedTask {
                guard !defaults.bool(forKey: Self.promptKey) else { return false }
                defaults.set(true, forKey: Self.promptKey)
            }
            do {
                _ = try await request()
                requestFailed = false
            } catch {
                requestFailed = true
            }
            status = await read()
        }
        return !previous.canDeliverReminders && status?.canDeliverReminders == true
    }
}

extension Store {
    @discardableResult
    func updateReminderAccess(_ intent: ReminderAccess.Intent = .check) async -> Task<Void, Never>? {
        guard !schedulingStopped, database.owner != nil, await reminderAccess.update(intent),
              !schedulingStopped, isLoaded else { return nil }
        restoreFocus()
        return Task { await calendarChanged() }
    }

    func refreshAfterTaskChange(plannedStart: Date?) async {
        if let plannedStart, plannedStart > .now, let refresh = await updateReminderAccess(.plannedTask) {
            await refresh.value
        } else {
            await refreshPlan()
        }
    }
}
