import SwiftUI

extension Store {
    func syncCallPrompts() {
        Task {
            let sent = await scheduleCalls(now: sources.now())
            if !schedulingStopped { callPrompts.didSync(sent) }
        }
    }

    func chooseCallIntensity(_ intensity: CallIntensity?) {
        callPrompts.choose(intensity)
        syncCallPrompts()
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
    @Environment(\.scenePhase) private var phase
    @State private var visible = false

    var body: some View {
        if (visible || store.callPrompts.needsNotice(store.profile)) && store.profile?.ringsForCalls == true && store.callPrompts.intensity == nil {
            Group {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("短い電話を使いますか？").font(.headline)
                        Spacer()
                        Button { visible = false } label: {
                            Image(systemName: "xmark").frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("閉じる")
                    }
                    Text(Self.message).font(.subheadline)
                    Text(SettingsCopy.ladderSharing).font(.footnote).foregroundStyle(Theme.text2)
                    let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
                    layout {
                        Button("ふつう") { select(.normal) }.fontWeight(.bold).tint(Theme.action)
                        Button("控えめ") { select(.gentle) }
                        Button("使わない") { visible = false }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(16)
                .card()
                .accessibilityIdentifier("call-prompt-notice")
            }
            .task(id: phase) {
                guard phase == .active, store.callPrompts.needsNotice(store.profile) else { return }
                visible = true
                store.callPrompts.choose(nil)
            }
        }
    }

    private func select(_ value: CallIntensity) {
        visible = false
        store.chooseCallIntensity(value)
    }
}

struct QuietTodayButton: View {
    @Environment(Store.self) private var store

    var body: some View {
        if store.profile?.ringsForCalls == true {
            let quiet = store.callPrompts.isQuiet(at: store.sources.now())
            Button {
                store.callPrompts.setQuiet(!quiet, at: store.sources.now())
                store.syncCallPrompts()
            } label: {
                Label(quiet ? "今日は電話を再開" : "今日は電話しないで",
                      systemImage: quiet ? "phone.down.fill" : "phone.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(quiet ? Theme.action : Theme.text2)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("quiet-today")
        }
    }
}

struct CallSyncFailure: View {
    @Environment(Store.self) private var store

    var body: some View {
        if store.callPrompts.syncFailed {
            Button("電話の設定を送れませんでした。もう一度送る", action: store.syncCallPrompts)
                .font(.footnote.weight(.semibold))
                .frame(minHeight: 44)
        }
    }
}
