import SwiftUI

extension Store {
    func syncCallPrompts() {
        syncCallPrompts(at: sources.now())
    }

    func syncCallPrompts(at now: Date) {
        callPrompts.retry.cancel()
        Task {
            await scheduleCalls(now: now, promptChange: true)
        }
    }

    func chooseCallIntensity(_ intensity: CallIntensity?) {
        callPrompts.choose(intensity)
        syncCallPrompts()
    }

    func resumeCallsToday() async {
        guard !schedulingStopped, callPrompts.isQuiet(at: sources.now()), callPrompts.resumeStatus != .sending else { return }
        callPrompts.resumeStatus = .sending
        do {
            try await api.delete("/v1/calls/quiet")
            guard !schedulingStopped, callPrompts.resumeStatus == .sending else { return }
            callPrompts.setQuiet(false, at: sources.now())
            syncCallPrompts()
        } catch {
            if callPrompts.resumeStatus == .sending { callPrompts.resumeStatus = .failed }
        }
    }
}

struct CallPromptSettings: View {
    @Environment(Store.self) private var store

    var body: some View {
        Section {
            Toggle("短い電話で声をかける", isOn: Binding(
                get: { store.callPrompts.intensity != nil },
                set: { store.chooseCallIntensity($0 ? .normal : nil) }
            ))
            .tint(Theme.fill)
            .accessibilityIdentifier("short-calls")
            if let intensity = store.callPrompts.intensity {
                Picker("声かけの強さ", selection: Binding(get: { intensity }, set: { store.chooseCallIntensity($0) })) {
                    ForEach(CallIntensity.allCases, id: \.self) { value in
                        Text(value.label).tag(value)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("call-intensity")
            }
            CallSyncFailure()
        } footer: {
            Text(SettingsCopy.ladderSharing)
        }
        .listRowBackground(Theme.surface2)
    }
}

struct CallPromptNotice: View {
    static let message = "予定の前と、行動を始められなかったときに、短い電話で声をかけます。"
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let canRead: Bool

    var body: some View {
        if canRead && !store.showsFocus && !store.showsSettings && !store.showsCapacity
            && !store.showsAIIntroduction && store.activeCall == nil && store.callPrompts.needsNotice(store.profile) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("短い電話を使いますか？").font(.headline)
                    Spacer()
                    Button(action: dismiss) {
                        Image(systemName: "xmark").frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("閉じる")
                }
                Text(Self.message).font(.subheadline)
                Text(SettingsCopy.ladderSharing).font(.footnote).foregroundStyle(Theme.text2)
                let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
                layout {
                    Button("ふつう") { store.chooseCallIntensity(.normal) }.fontWeight(.bold).tint(Theme.action)
                    Button("控えめ") { store.chooseCallIntensity(.gentle) }
                    Button("使わない", action: dismiss)
                }
                .buttonStyle(.bordered)
                .controlSize(.large)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(16)
            .card()
            .accessibilityIdentifier("call-prompt-notice")
        }
    }

    private func dismiss() {
        store.callPrompts.choose(nil)
    }
}

struct QuietTodayButton: View {
    @Environment(Store.self) private var store

    var body: some View {
        if store.profile?.ringsForCalls == true {
            let quiet = store.callPrompts.isQuiet(at: store.sources.now())
            Button {
                if quiet {
                    Task { await store.resumeCallsToday() }
                } else {
                    store.callPrompts.setQuiet(true, at: store.sources.now())
                    store.syncCallPrompts()
                }
            } label: {
                Label(quiet ? "今日は電話を再開" : "今日は電話しないで",
                      systemImage: quiet ? "phone.down.fill" : "phone.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(quiet ? Theme.action : Theme.text2)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .disabled(store.callPrompts.resumeStatus == .sending)
            .accessibilityIdentifier("quiet-today")
        }
    }
}

struct CallSyncFailure: View {
    @Environment(Store.self) private var store

    var body: some View {
        if store.callPrompts.resumeStatus == .failed, store.callPrompts.isQuiet(at: store.sources.now()) {
            Button("電話を再開できませんでした。もう一度試す") {
                Task { await store.resumeCallsToday() }
            }
            .font(.footnote.weight(.semibold))
            .frame(minHeight: 44)
        } else if store.callPrompts.syncFailed {
            Button("電話の設定を送れませんでした。もう一度送る", action: store.syncCallPrompts)
                .font(.footnote.weight(.semibold))
                .frame(minHeight: 44)
        }
    }
}
