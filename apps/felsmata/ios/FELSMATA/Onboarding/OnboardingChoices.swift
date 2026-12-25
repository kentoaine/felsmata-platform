import SwiftUI
import UserNotifications

struct OnboardingPermissions: View {
    @Environment(Store.self) private var store
    @Binding var choices: Choices

    struct Choices {
        enum Health { case available, selected, failed }
        var health = Health.available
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

    var body: some View {
        VStack(spacing: 12) {
            choice("通知", symbol: "bell.fill", purpose: "作業の開始と予定の終了を知らせます。",
                   status: notificationStatus, retry: store.reminderAccess.requestFailed) {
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
                   status: healthStatus, retry: choices.health == .failed) {
                do {
                    if store.database.owner != nil { try await HealthReader().requestAccess() }
                    choices.health = .selected
                } catch {
                    choices.health = .failed
                }
            }
            .accessibilityIdentifier("onboarding-health")
            Text(SettingsCopy.ladderSharing)
                .font(.footnote).foregroundStyle(Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
                .onAppear {
                    if store.callPrompts.choice == .undecided { store.callPrompts.choose(nil) }
                }
            Text(store.database.owner == nil ? "見本ではiPhoneの設定は変わりません。" : "あとから設定でも選べます。")
                .font(.footnote).foregroundStyle(Theme.text2)
        }
        .disabled(choices.requesting)
    }

    private func choice(_ title: String, symbol: String, purpose: String, status: String?, retry: Bool,
                        request: @escaping @MainActor () async -> Void) -> some View {
        Button {
            choices.requesting = true
            Task {
                await request()
                choices.requesting = false
            }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                SettingsLabel(title, symbol: symbol, tint: Theme.fill, value: status ?? (retry ? "再試行" : "選ぶ"))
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
