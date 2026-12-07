import SwiftUI

struct SleepSettings: View {
    @Environment(Store.self) private var store
    @State private var wake = ClockTime.date(minutes: 450)
    @State private var bed = ClockTime.date(minutes: 0)

    private var sleepMinutes: Int { (ClockTime.minutes(wake) - ClockTime.bedtimeMinutes(bed) + 2880) % 1440 }

    var body: some View {
        SettingsPage(title: "起床・就寝") {
            Section {
                DatePicker("寝る", selection: $bed, displayedComponents: .hourAndMinute)
                DatePicker("起きる", selection: $wake, displayedComponents: .hourAndMinute)
            } footer: {
                Text(sleepMinutes < 360 ? "6時間より短くなります。計画はこの時刻で作ります。" : "この時刻までに終わるように、今日の計画を組みます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear {
            guard let profile = store.profile else { return }
            wake = ClockTime.date(minutes: profile.wakeMinutes)
            bed = ClockTime.date(minutes: profile.bedtimeMinutes)
        }
        .onDisappear {
            let patch = ProfilePatch(bedtimeMinutes: ClockTime.bedtimeMinutes(bed), wakeMinutes: min(720, max(240, ClockTime.minutes(wake))))
            Task {
                try? await store.update(patch)
                await store.refreshDay()
            }
        }
    }
}
