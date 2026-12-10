import SwiftUI

struct LifeRoutineEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var draft: LifeRoutine
    @State private var saveFailed = false

    init(routine: LifeRoutine) {
        _draft = State(initialValue: routine)
    }

    var body: some View {
        SettingsPage(title: "食事と支度") {
            Section("食事の時刻") {
                meal("朝食", minutes: $draft.breakfast, initialMinute: 480)
                meal("昼食", minutes: $draft.lunch, initialMinute: 720)
                meal("夕食", minutes: $draft.dinner, initialMinute: 1080)
            }
            .listRowBackground(Theme.surface2)
            Section {
                Toggle("朝の支度と移動", isOn: enabled($draft.prepMinutes, initial: 60))
                if let minutes = draft.prepMinutes {
                    Stepper("\(minutes)分", value: Binding(get: { draft.prepMinutes ?? 60 }, set: { draft.prepMinutes = $0 }), in: 0...180)
                        .monospacedDigit()
                        .accessibilityLabel("支度と移動の分数")
                        .accessibilityValue("\(minutes)分")
                }
            } footer: {
                Text("オンにした項目だけ、計画を作るときに送ります。")
            }
            .listRowBackground(Theme.surface2)
        }
        .environment(\.timeZone, Timestamp.planCalendar.timeZone)
        .tint(Theme.fill)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("保存") { save() }
                    .disabled(draft == store.lifeRoutine)
            }
        }
        .alert("食事と支度を保存できませんでした", isPresented: $saveFailed) {
            Button("閉じる", role: .cancel) {}
        }
    }

    @ViewBuilder private func meal(_ title: String, minutes: Binding<Int?>, initialMinute: Int) -> some View {
        Toggle(title, isOn: enabled(minutes, initial: initialMinute))
        if minutes.wrappedValue != nil {
            DatePicker("\(title)の時刻", selection: Binding {
                ClockTime.date(minutes: minutes.wrappedValue ?? initialMinute, calendar: Timestamp.planCalendar)
            } set: { date in
                minutes.wrappedValue = ClockTime.minutes(date, calendar: Timestamp.planCalendar)
            }, displayedComponents: .hourAndMinute)
        }
    }

    private func enabled(_ minutes: Binding<Int?>, initial: Int) -> Binding<Bool> {
        Binding {
            minutes.wrappedValue != nil
        } set: { isOn in
            minutes.wrappedValue = isOn ? minutes.wrappedValue ?? initial : nil
        }
    }

    private func save() {
        do {
            try store.saveLifeRoutine(draft)
            dismiss()
        } catch {
            saveFailed = true
        }
    }
}
