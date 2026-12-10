import SwiftUI

struct CallTimesSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(Store.self) private var store
    @State private var morningOn = true
    @State private var morning = ClockTime.date(minutes: 480)
    @State private var eveningOn = true
    @State private var evening = ClockTime.date(minutes: 1320)
    @State private var placeOn = PlaceReader.shared.isEnabled
    @State private var ring: RingStatus?
    @State private var ringFailure: String?
    @State private var statusFailure: String?
    @State private var ringRevision = 0
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        SettingsPage(title: "電話の時刻") {
            Section {
                Toggle("朝の電話", isOn: $morningOn).tint(Theme.fill)
                if morningOn { DatePicker("時刻", selection: $morning, displayedComponents: .hourAndMinute) }
            } footer: {
                Text("今日の予定と進め方の案を伝えます。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                Toggle("夜の電話", isOn: $eveningOn).tint(Theme.fill)
                if eveningOn { DatePicker("時刻", selection: $evening, displayedComponents: .hourAndMinute) }
            } footer: {
                Text("今日のふりかえりと、明日の置き場所を決めます。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                Toggle("出やすい場所を覚える", isOn: $placeOn)
                    .tint(Theme.fill)
                    .onChange(of: placeOn) { _, isOn in if isOn { PlaceReader.shared.enable() } }
            } footer: {
                Text("予定が終わった10分後にも声をかけます。出なかった時間帯と場所はこのiPhoneの中で覚え、同じ場面では控えます。位置はサーバーに送りません。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                Button {
                    Task { await ringSoon() }
                } label: {
                    Label("1分後に鳴らす", systemImage: "phone.arrow.down.left.fill")
                }
                .accessibilityIdentifier("ring-test")
                ForEach([model.voipRegistration.note(), ring?.serverRegistrationNote(), ring?.anchorNote(),
                         ring?.nextNote(), ring?.lastNote(), ringFailure, statusFailure].compactMap { $0 }, id: \.self) { note in
                    Text(note).font(.footnote).monospacedDigit().foregroundStyle(Theme.text2)
                }
            } header: {
                Text("着信テスト")
            } footer: {
                Text("押したあと、画面を閉じて待ちます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .task(id: scenePhase == .active ? ringRevision : nil) {
            if scenePhase == .active { await readRing() }
        }
        .onAppear {
            guard let profile = store.profile else { return }
            morningOn = profile.morningCallMinutes != nil
            eveningOn = profile.eveningCallMinutes != nil
            if let minutes = profile.morningCallMinutes { morning = ClockTime.date(minutes: minutes) }
            if let minutes = profile.eveningCallMinutes { evening = ClockTime.date(minutes: minutes) }
        }
        .onDisappear {
            let patch = ProfilePatch(morningCallMinutes: .some(morningOn ? min(780, max(240, ClockTime.minutes(morning))) : nil),
                                     eveningCallMinutes: .some(eveningOn ? ClockTime.eveningMinutes(evening) : nil))
            Task {
                try? await store.update(patch)
                await store.refreshDay()
            }
        }
    }

    private func readRing() async {
        let path = "/v1/calls/ring-status"
        do {
            let status: RingStatus = try await store.api.get(path)
            guard !Task.isCancelled, model.store === store else { return }
            ring = status
            statusFailure = nil
            guard !status.device else { return }

            await model.registerDevice(serverDevice: false)
            guard !Task.isCancelled, model.store === store else { return }
            let registration = model.voipRegistration
            let updated: RingStatus = try await store.api.get(path)
            guard !Task.isCancelled, model.store === store else { return }
            model.confirmVoipRegistration(device: updated.device, after: registration)
            ring = updated
        } catch {
            guard !Task.isCancelled, model.store === store else { return }
            statusFailure = "着信状況の確認に失敗（\(APIClient.Failure.note(for: error))）"
        }
    }

    private func ringSoon() async {
        do {
            try await store.api.send("POST", "/v1/calls/ring-test", RingTestInput(afterSeconds: 60))
            ringFailure = nil
        } catch {
            ringFailure = APIClient.Failure.note(for: error)
        }
        ringRevision += 1
    }
}
