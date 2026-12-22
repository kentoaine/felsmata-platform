import SwiftUI
import os

/// 設定は「短い一覧 → くわしい画面」の二段。一覧には項目名と今の状態だけを置く。
struct SettingsView: View {
    @Environment(Store.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(Auth.self) private var auth
    @Environment(\.dismiss) private var dismiss
    @State private var confirmErase = false
    private static let logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "settings")

    private var email: String? {
        if case .signedIn(let user) = auth.state { return user.email }
        return nil
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        Image("face_happy")
                            .resizable()
                            .scaledToFit()
                            .frame(width: 64, height: 64)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("FELSMATA").font(.system(size: 20, weight: .bold))
                            if let email {
                                Text(email).font(.footnote).foregroundStyle(Theme.text2).lineLimit(1).truncationMode(.middle)
                            }
                        }
                    }
                    .listRowBackground(Color.clear)
                }
                Section("会話") {
                    link("AI の利用", "hand.raised.fill", Theme.fill,
                         value: store.profile?.allowsAdditionalAI == true ? "追加あり" : nil) { AIConsentSettings() }
                    link("電話の時刻", "phone.fill", Theme.fill, value: callTimes) { CallTimesSettings() }
                    link("会話のメモリ", "brain.head.profile", Theme.lavender) { MemorySettings() }
                    link("進め方", "slider.horizontal.3", Theme.blue) { WorkStyleSettings() }
                }
                Section("生活") {
                    ReminderSettingsRow()
                        .listRowBackground(Theme.surface2)
                    link("起床・就寝", "bed.double.fill", Theme.lavender, value: sleepTimes) { SleepSettings() }
                    link("生活の時間帯", "clock.fill", Theme.fill) { LifeBlockSettings() }
                    link("集中", "timer", Theme.blue, value: FocusShield.isOn ? "制限あり" : nil) { FocusSettings() }
                }
                Section("連携") {
                    link("ヘルスケアと Oura", "heart.fill", Theme.magenta) { HealthSettings() }
                    link("カレンダー", "calendar", Theme.blue, value: CalendarReader.isAuthorized ? "接続済み" : "未接続") { CalendarSettings() }
                    link("タスクの取り込み", "tray.and.arrow.down.fill", Theme.fill) {
                        ScrollView { TaskImportView().padding(20) }
                            .background(Theme.surface)
                            .navigationTitle("タスクの取り込み")
                    }
                    link("Watch の録音", "applewatch", Theme.lavender, value: CapturePermissions.summary) { WatchCaptureSettings() }
                    link("AI エージェント", "sparkles", Theme.lavender) { AgentSettings() }
                    link("チームへの共有", "person.2.fill", Theme.fill) { ShareSettings() }
                }
                Section {
                    Button(role: .destructive) { confirmErase = true } label: {
                        SettingsLabel("このiPhoneの記録を消す", symbol: "trash.fill", tint: Theme.text3, isDestructive: true)
                    }
                    Button(role: .destructive) {
                        Task {
                            await model.signOut()
                            dismiss()
                        }
                    } label: {
                        SettingsLabel("ログアウト", symbol: "rectangle.portrait.and.arrow.right", tint: Theme.text3, isDestructive: true)
                    }
                } header: {
                    Text("データ")
                } footer: {
                    Text(SettingsCopy.dataFooter)
                }
                .listRowBackground(Theme.surface2)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .navigationTitle("設定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("閉じる")
                        .accessibilityIdentifier("settings-close")
                }
            }
            .confirmationDialog("健康の数値・通話の文字起こし・会話のメモリ・生活の時間帯・食事と支度の設定・渡しかけの文章を消しますか？", isPresented: $confirmErase, titleVisibility: .visible) {
                Button("消す", role: .destructive) {
                    do {
                        try store.eraseLocalRecords()
                    } catch {
                        Self.logger.error("erase_all_failed")
                    }
                    Task { await store.refreshDay() }
                }
                Button("キャンセル", role: .cancel) {}
            }
        }
    }

    private var callTimes: String {
        guard let profile = store.profile else { return "" }
        return [CallTimeSetting(.morning, profile: profile).summary, CallTimeSetting(.evening, profile: profile).summary]
            .compactMap { $0 }.joined(separator: "・")
    }

    private var sleepTimes: String {
        guard let profile = store.profile else { return "" }
        return "\(ClockTime.text(minutes: profile.bedtimeMinutes)) – \(ClockTime.text(minutes: profile.wakeMinutes))"
    }

    private func link<Destination: View>(_ title: String, _ symbol: String, _ tint: Color, value: String? = nil,
                                         @ViewBuilder destination: @escaping () -> Destination) -> some View {
        NavigationLink {
            destination().environment(store)
        } label: {
            SettingsLabel(title, symbol: symbol, tint: tint, value: value)
        }
        .listRowBackground(Theme.surface2)
    }
}
