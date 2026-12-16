import SwiftUI

struct MorningCallSetting {
    var enabled = true
    var automatic = true
    var time = ClockTime.date(minutes: 480)

    init(profile: ProfileDTO? = nil) {
        guard let profile else { return }
        enabled = profile.morningCallMinutes != nil
        automatic = profile.morningCallAuto ?? true
        if let minutes = profile.morningCallMinutes { time = ClockTime.date(minutes: minutes) }
    }

    var minutes: Int? { enabled ? min(780, max(240, ClockTime.minutes(time))) : nil }
    var summary: String? { minutes.map { automatic ? "おまかせ" : ClockTime.text(minutes: $0) } }
    var patch: ProfilePatch { ProfilePatch(morningCallMinutes: .some(minutes), morningCallAuto: automatic) }
}

struct MorningCallMode: View {
    @Binding var automatic: Bool

    var body: some View {
        Picker("朝の時刻", selection: $automatic) {
            Text("おまかせ").tag(true)
            Text("時刻を指定").tag(false)
        }
        .pickerStyle(.segmented)
    }
}

struct CallTimesSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(Store.self) private var store
    @State private var morning = MorningCallSetting()
    @State private var eveningOn = true
    @State private var evening = ClockTime.date(minutes: 1320)
    @State private var ring: RingStatus?
    @State private var ringFailure: String?
    @State private var statusFailure: String?
    @State private var ringRevision = 0
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        SettingsPage(title: "電話の時刻") {
            Section {
                Toggle("朝の電話", isOn: $morning.enabled).tint(Theme.fill)
                if morning.enabled {
                    MorningCallMode(automatic: $morning.automatic)
                    if !morning.automatic {
                        DatePicker("時刻", selection: $morning.time, displayedComponents: .hourAndMinute)
                    }
                }
            } footer: {
                Text(morning.enabled && morning.automatic ? "ふだんの起床と予定に合わせて鳴らします。" : "今日の予定と進め方の案を伝えます。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                Toggle("夜の電話", isOn: $eveningOn).tint(Theme.fill)
                if eveningOn { DatePicker("時刻", selection: $evening, displayedComponents: .hourAndMinute) }
            } footer: {
                Text("今日のふりかえりと、明日の置き場所を決めます。")
            }
            .listRowBackground(Theme.surface2)
            CallPlaceSettings()
            CallLearningSettings()
            Section {
                Button {
                    Task { await ringSoon() }
                } label: {
                    Label("1分後に鳴らす", systemImage: "phone.arrow.down.left.fill")
                }
                .accessibilityIdentifier("ring-test")
                ForEach([model.voipRegistration.note(), ring?.serverRegistrationNote(), ring?.anchorNote(),
                         ring?.nextNote(), ring?.lastNote(), ring?.previousDecisionNote(), ringFailure, statusFailure]
                    .compactMap { $0 }, id: \.self) { note in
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
            morning = MorningCallSetting(profile: profile)
            eveningOn = profile.eveningCallMinutes != nil
            if let minutes = profile.eveningCallMinutes { evening = ClockTime.date(minutes: minutes) }
        }
        .onDisappear {
            guard let profile = store.profile else { return }
            let eveningMinutes = eveningOn ? ClockTime.eveningMinutes(evening) : nil
            guard morning.minutes != profile.morningCallMinutes || morning.automatic != (profile.morningCallAuto ?? true)
                    || eveningMinutes != profile.eveningCallMinutes else { return }
            var patch = morning.patch
            patch.eveningCallMinutes = .some(eveningMinutes)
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

private struct CallLearningSettings: View {
    @Environment(Store.self) private var store
    @State private var timing = CallTiming()
    @State private var clearing = false
    @State private var failure: String?

    var body: some View {
        Section {
            DisclosureGroup {
                HStack {
                    count("出た", "phone.fill", timing.responses[.answered])
                    count("断った", "phone.down", timing.responses[.declined])
                    count("鳴り終わり", "clock", timing.responses[.timedOut])
                    count("良くなかった", "hand.thumbsdown", timing.responses[.badTime])
                }
                HStack {
                    count("追加", "plus.circle", timing.replies[.add])
                    count("電話", "phone.arrow.up.right", timing.replies[.call])
                    count("なし", "minus.circle", timing.replies[.none])
                    count("無反応", "bell.slash", timing.replies[.ignored])
                }
                ForEach(CallTiming.Feature.allCases, id: \.self) { feature in
                    LabeledContent(feature.rawValue) {
                        Text("\(timing.counts[feature, default: 0])件")
                        Text(String(format: "%+.2f", timing.weight(feature)))
                    }
                }
                Button("学習を消す", systemImage: "trash") { clearing = true }
                    .confirmationDialog("応答の記録と重みを消しますか？", isPresented: $clearing, titleVisibility: .visible) {
                        Button("消す", role: .destructive) {
                            do {
                                try store.database.clearCallTiming()
                                store.callFeedback = nil
                                timing = CallTiming()
                                failure = nil
                                Task { await store.scheduleCalls(now: .now) }
                            } catch { failure = "消せませんでした" }
                        }
                    }
            } label: {
                Label("声かけの学習", systemImage: "chart.bar")
            }
            if let failure { Text(failure) }
        } footer: {
            Text("＋は電話に出やすい傾向、−は控える目安です。")
        }
        .monospacedDigit()
        .listRowBackground(Theme.surface2)
        .onAppear {
            do { timing = try store.database.callTiming() }
            catch { failure = "読み込めませんでした" }
        }
    }

    private func count(_ label: String, _ symbol: String, _ value: Int?) -> some View {
        VStack {
            Image(systemName: symbol)
            Text("\(value ?? 0)")
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label) \(value ?? 0)件")
    }
}

private struct CallPlaceSettings: View {
    @Environment(Store.self) private var store
    @AppStorage("requestedAlwaysLocation") private var requestedAlways = false
    @State private var failure: String?
    @State private var removing = false
    private let reader = PlaceReader.shared

    var body: some View {
        Section {
            if reader.isEnabled {
                HStack {
                    ForEach(PlaceLabel.allCases, id: \.self) { label in
                        let selected = reader.currentPlace?.current(at: .now) == label
                        Button {
                            do {
                                guard let point = reader.point else { throw SavedPlace.Failure.unavailable }
                                try store.database.labelPlace(point, as: label)
                                reader.reload()
                                failure = nil
                            } catch SavedPlace.Failure.full { failure = "登録は20件までです" }
                            catch SavedPlace.Failure.unavailable {
                                reader.refresh()
                                failure = "現在地を確認してもう一度お試しください"
                            } catch { failure = "保存できませんでした" }
                        } label: {
                            Image(systemName: label.symbol)
                                .frame(maxWidth: .infinity, minHeight: 48)
                                .background(selected ? Theme.fill : Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(label.rawValue)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
                if reader.point == nil {
                    Button("現在地を確認", systemImage: "location") { reader.refresh() }
                }
                if reader.authorization == .authorizedWhenInUse, !requestedAlways {
                    Button("出入りを覚える（常に許可）", systemImage: "location.circle") {
                        requestedAlways = true
                        reader.enableAlways()
                    }
                } else if let url = URL(string: UIApplication.openSettingsURLString) {
                    Link(destination: url) {
                        Label(reader.canMonitor ? "出入りを覚える・オン" : "出入りを覚える・オフ", systemImage: "location.circle")
                    }
                }
                if reader.regionFailure { Text("出入りを確認できませんでした") }
            } else if reader.authorization == .notDetermined {
                Button("使用中の現在地を許可", systemImage: "location") { reader.enable() }
            } else if let url = URL(string: UIApplication.openSettingsURLString) {
                Link("位置情報の設定", destination: url)
            }
            if reader.failed { Text("場所を読み込めませんでした") }
            if let failure { Text(failure) }
            if !reader.places.isEmpty {
                Button("場所を消す（\(reader.places.count)）", systemImage: "trash") { removing = true }
                    .confirmationDialog("このiPhoneに保存した場所をすべて消しますか？", isPresented: $removing, titleVisibility: .visible) {
                        Button("すべて消す", role: .destructive) {
                            do {
                                try store.database.removePlaces()
                                store.callFeedback?.outcome.place = nil
                                reader.reload()
                                failure = nil
                            } catch { failure = "消せませんでした" }
                        }
                    }
            }
        } header: {
            Text("いまいる場所")
        } footer: {
            Text("電話に出やすい場所をこのiPhoneで覚えます。\(SettingsCopy.placeSharing)")
        }
        .listRowBackground(Theme.surface2)
        .onAppear { reader.refresh() }
    }
}
