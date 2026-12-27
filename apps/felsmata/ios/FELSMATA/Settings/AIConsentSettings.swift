import SwiftUI

extension ProfileDTO {
    private var introductionKey: String { "aiIntroduction.\(AIConsent.currentVersion).\(userId.uuidString)" }

    var needsAIIntroduction: Bool {
        !allowsCallSharing && !UserDefaults.standard.bool(forKey: introductionKey)
    }

    func markAIIntroductionSeen() {
        UserDefaults.standard.set(true, forKey: introductionKey)
    }
}

/// 通話を始めるときに、何がどこへ渡るか。文は `SettingsCopy.callSharing` に書く。
private struct CallSharingFigure: View {
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let large = typeSize.isAccessibilitySize
        let layout = large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 16))
        VStack(alignment: .leading, spacing: 14) {
            layout {
                VStack(alignment: .leading, spacing: 10) {
                    Label("あなたのこと", systemImage: "person.text.rectangle")
                    Label("予定の題名", systemImage: "calendar")
                }
                Image(systemName: large ? "arrow.down" : "arrow.right").foregroundStyle(Theme.text2)
                Label("通話のAI", systemImage: "waveform").foregroundStyle(Theme.action)
            }
            .font(.headline)
            Label("サーバーに残さない", systemImage: "externaldrive.badge.xmark")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text2)
        }
        .padding(.vertical, 6)
        .accessibilityHidden(true)
    }
}

struct AIConsentSettings: View {
    enum Presentation {
        case pushed
        /// シートでは閉じるボタンを出す。続ける通話があれば、その場で始められる。
        case sheet(startCall: (() -> Void)?)
    }

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    var presentation = Presentation.pushed
    @State private var saving = false
    @State private var failed = false

    var body: some View {
        SettingsPage(title: "AI の利用") {
            Section("同意すると、通話のAIに渡すもの") {
                if store.profile?.hasOutdatedAIConsent == true {
                    Label(SettingsCopy.consentChanged, systemImage: "exclamationmark.circle").font(.subheadline.weight(.semibold))
                        .accessibilityIdentifier("ai-consent-changed")
                }
                CallSharingFigure()
                Text(SettingsCopy.callSharing).font(.subheadline).foregroundStyle(Theme.text2)
                if store.profile?.hasOutdatedAIConsent == true {
                    PrimaryButton("同意する", symbol: "checkmark") { save(true) }
                        .dimmedWhenDisabled(saving)
                        .accessibilityIdentifier("ai-consent-again")
                    status
                }
            }
            .listRowBackground(Theme.surface2)
            Section("通話とタスク") {
                service("ElevenLabs", "waveform", SettingsCopy.elevenLabs)
                service("OpenAI", "checklist", SettingsCopy.openAI)
            }
            .listRowBackground(Theme.surface2)
            Section {
                service("Anthropic", "brain.head.profile", SettingsCopy.anthropic)
                service("TypeSafe", "arrow.triangle.branch", SettingsCopy.typeSafe)
                service("Sarashina", "magnifyingglass", SettingsCopy.sarashina)
                service("いつものAIとの対話", "bubble.left.and.bubble.right", SettingsCopy.introduction)
                Label(SettingsCopy.aiPrivacy, systemImage: "lock.shield")
                    .font(.footnote).foregroundStyle(Theme.text2)
                Toggle("上記の追加送信に同意する", isOn: Binding(
                    get: { store.profile?.allowsAdditionalAI == true }, set: save))
                    .tint(Theme.fill)
                    .disabled(saving || store.profile == nil)
                status
            } header: {
                Text("同意すると追加で送る情報")
            } footer: {
                Text(SettingsCopy.aiChoice)
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear { store.profile?.markAIIntroductionSeen() }
        .interactiveDismissDisabled(saving)
        .toolbar {
            if case .sheet(let startCall) = presentation {
                ToolbarItem(placement: .cancellationAction) {
                    Button("閉じる") { dismiss() }.disabled(saving)
                }
                if let startCall {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("電話で話す") {
                            startCall()
                            dismiss()
                        }
                        .disabled(saving)
                    }
                }
            }
        }
    }

    @ViewBuilder private var status: some View {
        if saving { ProgressView("保存中") }
        if failed { Text("変更を確認できません。もう一度お試しください。").foregroundStyle(Theme.text2) }
    }

    private func service(_ name: String, _ icon: String, _ detail: String) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 4) {
                Text(name).font(.headline)
                Text(detail).font(.subheadline).foregroundStyle(Theme.text2)
            }
        } icon: {
            Image(systemName: icon).foregroundStyle(Theme.action).accessibilityHidden(true)
        }
    }

    private func save(_ enabled: Bool) {
        guard !saving else { return }
        saving = true
        failed = false
        let confirming = store.profile?.hasOutdatedAIConsent == true
        Task {
            defer { saving = false }
            do {
                try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: enabled)))
                failed = (enabled ? store.profile?.allowsCallSharing : store.profile?.allowsAdditionalAI) != enabled
            } catch {
                failed = true
            }
            // 確かめ直すためだけに出したシートは、答えたら閉じる。
            if confirming, !failed, case .sheet(startCall: nil) = presentation { dismiss() }
        }
    }
}
