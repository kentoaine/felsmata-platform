import SwiftUI
import UserNotifications

struct OnboardingPermissions: View {
    @Environment(Store.self) private var store
    @Binding var choices: Choices

    struct Choices {
        enum Health { case available, selected, failed }
        enum Calls: String {
            case off = "オフ"
            case on = "オン"
            case microphoneDenied = "オン・マイク未許可"
        }

        var health = Health.available
        var calendar: Bool?
        var calls = Calls.off
        var requesting = false
        #if DEBUG
        var sampleNotifications = false
        #endif
    }

    private var notificationStatus: String? {
        #if DEBUG
        if store.database.owner == nil { return choices.sampleNotifications ? "選択済み" : nil }
        #endif
        guard let status = store.reminderAccess.status, status != .notDetermined else { return nil }
        return status.reminderStatus
    }

    private var healthStatus: String? {
        if choices.health == .selected { return "確認済み" }
        #if DEBUG
        if store.database.owner == nil { return nil }
        #endif
        return HealthReader.isAvailable ? nil : "利用できません"
    }

    private var calendarStatus: String? {
        if store.database.owner == nil { return choices.calendar == true ? "選択済み" : nil }
        if store.sources.calendarAvailable() { return "接続済み" }
        return choices.calendar == false ? "未許可" : nil
    }

    var body: some View {
        VStack(spacing: 12) {
            choice("通知", symbol: "bell.fill", purpose: "作業の開始と予定の終了を知らせます。",
                   status: notificationStatus, action: store.reminderAccess.requestFailed ? "再試行" : "選ぶ") {
                #if DEBUG
                if store.database.owner == nil {
                    choices.sampleNotifications = true
                    return
                }
                #endif
                await store.updateReminderAccess(.request)
            }
            .accessibilityIdentifier("onboarding-reminders")
            choice("ヘルスケア", symbol: "heart.fill", purpose: "睡眠や心拍を今日の計画の目安にします。",
                   status: healthStatus, action: choices.health == .failed ? "再試行" : "選ぶ") {
                do {
                    if store.database.owner != nil { try await HealthReader().requestAccess() }
                    choices.health = .selected
                } catch {
                    choices.health = .failed
                }
            }
            .accessibilityIdentifier("onboarding-health")
            choice("カレンダー", symbol: "calendar", purpose: "予定の無い時間に作業を置きます。",
                   status: calendarStatus) {
                choices.calendar = store.database.owner == nil ? true : await store.sources.requestCalendar()
            }
            .accessibilityIdentifier("onboarding-calendar")
            choice("電話", symbol: "phone.fill", purpose: "朝と夜、予定の前に、短い電話で声をかけます。",
                   action: choices.calls.rawValue) {
                if choices.calls == .off {
                    let allowed = store.database.owner == nil ? true : await store.sources.requestMicrophone()
                    choices.calls = allowed ? .on : .microphoneDenied
                } else {
                    choices.calls = .off
                }
            }
            .accessibilityIdentifier("onboarding-calls")
            Text(store.database.owner == nil ? "見本ではiPhoneの設定は変わりません。" : "あとから設定でも選べます。")
                .font(.footnote).foregroundStyle(Theme.text2)
        }
        .disabled(choices.requesting)
    }

    private func choice(_ title: String, symbol: String, purpose: String, status: String? = nil, action: String = "選ぶ",
                        request: @escaping @MainActor () async -> Void) -> some View {
        Button {
            choices.requesting = true
            Task {
                await request()
                choices.requesting = false
            }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                SettingsLabel(title, symbol: symbol, tint: Theme.fill, value: status ?? action)
                Text(purpose).font(.subheadline).foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .multilineTextAlignment(.leading)
            .padding(16)
            .contentShape(Rectangle())
            .card()
        }
        .buttonStyle(.plain)
        .disabled(status != nil)
    }
}
