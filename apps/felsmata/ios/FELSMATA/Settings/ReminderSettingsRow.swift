import SwiftUI
import UserNotifications

struct ReminderSettingsRow: View {
    @Environment(Store.self) private var store
    @Environment(\.openURL) private var openURL

    var body: some View {
        let access = store.reminderAccess
        let ask = access.status == .notDetermined
        Button {
            if ask {
                Task { await store.updateReminderAccess(.request) }
            } else if let settings = URL(string: UIApplication.openNotificationSettingsURLString) {
                openURL(settings)
            }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    SettingsLabel("通知", symbol: "bell.fill", tint: Theme.fill, value: access.status?.reminderStatus)
                    Image(systemName: ask ? "plus.circle" : "arrow.up.right")
                        .foregroundStyle(Theme.action)
                        .accessibilityHidden(true)
                }
                if access.requestFailed {
                    Text("確認できませんでした。もう一度お試しください").font(.footnote).foregroundStyle(Theme.text2)
                }
            }
        }
        .buttonStyle(.plain)
        .disabled(access.status == nil || access.requesting)
        .accessibilityHint(ask ? "通知の許可を求めます" : "iPhoneの通知設定を開きます")
        .accessibilityIdentifier("reminder-settings")
    }
}

struct OnboardingReminders: View {
    @Environment(Store.self) private var store
    @Binding var enabled: Bool

    var body: some View {
        Group {
            if let status = store.reminderAccess.status, status != .notDetermined {
                ReminderSettingsRow()
            } else {
                Toggle(isOn: $enabled) {
                    Label("作業の開始と予定の終了を通知", systemImage: "bell")
                        .font(.subheadline.weight(.semibold))
                }
                .tint(Theme.fill)
                .accessibilityIdentifier("onboarding-reminders")
            }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 60)
        .card()
    }
}
