import SwiftUI

struct CallTimeSetting {
    enum Period: String { case morning = "朝", evening = "夜" }

    let period: Period
    var enabled: Bool
    var automatic: Bool
    var time: Date

    init(_ period: Period, profile: ProfileDTO? = nil) {
        self.period = period
        let morning = period == .morning
        let saved = morning ? profile?.morningCallMinutes : profile?.eveningCallMinutes
        enabled = profile == nil || saved != nil
        automatic = morning ? profile?.morningCallAuto ?? true : profile?.eveningCallAuto ?? (profile == nil)
        time = ClockTime.date(minutes: saved ?? (morning ? 480 : 1320))
    }

    var minutes: Int? {
        guard enabled else { return nil }
        return period == .morning ? min(780, max(240, ClockTime.minutes(time))) : ClockTime.eveningMinutes(time)
    }

    var summary: String? {
        minutes.map { period.rawValue + " " + (automatic ? "おまかせ" : ClockTime.text(minutes: $0)) }
    }

    /// 鳴らすかどうかと、鳴らすときの朝と夜。
    static func summary(_ profile: ProfileDTO) -> String {
        summary(rings: profile.ringsForCalls, Self(.morning, profile: profile), Self(.evening, profile: profile))
    }

    static func summary(rings: Bool, _ settings: Self...) -> String {
        guard rings else { return "鳴らさない" }
        let times = settings.compactMap(\.summary)
        return times.isEmpty ? "オン" : times.joined(separator: "・")
    }

    func write(to patch: inout ProfilePatch, changedFrom profile: ProfileDTO? = nil) {
        if let profile {
            let saved = Self(period, profile: profile)
            guard minutes != saved.minutes || automatic != saved.automatic else { return }
        }
        switch period {
        case .morning:
            patch.morningCallMinutes = .some(minutes)
            patch.morningCallAuto = automatic
        case .evening:
            patch.eveningCallMinutes = .some(minutes)
            patch.eveningCallAuto = automatic
        }
    }
}

struct CallTimeMode: View {
    @Binding var setting: CallTimeSetting

    var body: some View {
        Picker("\(setting.period.rawValue)の時刻", selection: $setting.automatic) {
            Text("おまかせ").tag(true)
            Text("時刻を指定").tag(false)
        }
        .pickerStyle(.segmented)
    }
}

private struct CallTimeSection: View {
    @Binding var setting: CallTimeSetting

    var body: some View {
        Section {
            Toggle("\(setting.period.rawValue)の電話", isOn: $setting.enabled).tint(Theme.fill)
            if setting.enabled {
                CallTimeMode(setting: $setting)
                if !setting.automatic {
                    DatePicker("時刻", selection: $setting.time, displayedComponents: .hourAndMinute)
                }
            }
        } footer: {
            if setting.enabled && setting.automatic {
                if setting.period == .morning {
                    Text("ふだんの起床と予定に合わせて鳴らします。")
                } else if let minutes = setting.minutes {
                    Text("\(ClockTime.text(minutes: minutes))を目安に、曜日ごとの希望と予定に合わせます。").monospacedDigit()
                }
            } else {
                Text(setting.period == .morning ? "今日の予定と進め方の案を伝えます。" : "今日のふりかえりと、明日の置き場所を決めます。")
            }
        }
        .listRowBackground(Theme.surface2)
    }
}

struct CallTimesSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(Store.self) private var store
    @State private var rings = false
    @State private var morning = CallTimeSetting(.morning)
    @State private var evening = CallTimeSetting(.evening)
    @State private var ring: RingStatus?
    @State private var ringFailure: String?
    @State private var statusFailure: String?
    @State private var ringRevision = 0
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        SettingsPage(title: "電話") {
            Section {
                Toggle("電話で鳴らす", isOn: $rings).tint(Theme.fill).accessibilityIdentifier("ring-for-calls")
            } footer: {
                if !rings { Text("自分からかけたときだけ話します。") }
            }
            .listRowBackground(Theme.surface2)
            if rings {
                CallPromptSettings()
                CallTimeSection(setting: $morning)
                CallTimeSection(setting: $evening)
            }
            CallPlaceSettings()
            if rings { CallLearningSettings() }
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
            rings = profile.ringsForCalls
            morning = CallTimeSetting(.morning, profile: profile)
            evening = CallTimeSetting(.evening, profile: profile)
        }
        .onDisappear {
            guard let profile = store.profile else { return }
            var patch = ProfilePatch()
            morning.write(to: &patch, changedFrom: profile)
            evening.write(to: &patch, changedFrom: profile)
            if rings != profile.ringsForCalls { patch.ringForCalls = rings }
            guard patch.morningCallMinutes != nil || patch.eveningCallMinutes != nil || patch.ringForCalls != nil else { return }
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
            Text("予定のあとの声かけで、＋は出やすい傾向、−は控える目安です。")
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
    @State private var name = ""
    private let reader = PlaceReader.shared

    private var nearby: SavedPlace? {
        reader.point.flatMap { SavedPlace.nearest(to: $0, in: reader.places) }
    }

    private func save(_ label: PlaceLabel) {
        do {
            guard let point = reader.point else { throw SavedPlace.Failure.unavailable }
            try store.database.labelPlace(point, as: label, name: name)
            reader.reload()
            name = nearby?.name ?? ""
            store.refreshPlaces()
            failure = nil
        } catch SavedPlace.Failure.full { failure = "登録は20件までです" }
        catch SavedPlace.Failure.unavailable {
            reader.refresh()
            failure = "現在地を確認してもう一度お試しください"
        } catch { failure = "保存できませんでした" }
    }

    var body: some View {
        Section {
            if reader.isEnabled {
                HStack {
                    TextField("名前（任意）", text: $name)
                        .onChange(of: name) { _, value in
                            if value.count > SavedPlace.nameLimit { name = SavedPlace.cleanedName(value) ?? "" }
                        }
                        .onChange(of: nearby?.id, initial: true) { name = nearby?.name ?? "" }
                        .onSubmit { if let nearby { save(nearby.label) } }
                    if let nearby, SavedPlace.cleanedName(name) != nearby.name {
                        Button("保存") { save(nearby.label) }.buttonStyle(.borderless)
                    }
                }
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(["図書館", "研究室", "カフェ", "コワーキング"], id: \.self) { choice in
                            Button(choice) { name = choice }
                                .buttonStyle(.bordered).buttonBorderShape(.capsule)
                                .font(.caption).frame(minHeight: 44)
                        }
                    }
                }
                .scrollIndicators(.hidden)
                HStack {
                    ForEach(PlaceLabel.allCases, id: \.self) { label in
                        let selected = reader.currentPlace?.current(at: .now) == label
                        Button { save(label) } label: {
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
            let count = reader.places.count + store.lifeBlocks.filter { $0.place != nil }.count
            if count > 0 {
                Button("場所を消す（\(count)）", systemImage: "trash") { removing = true }
                    .confirmationDialog("このiPhoneに保存した場所をすべて消しますか？", isPresented: $removing, titleVisibility: .visible) {
                        Button("すべて消す", role: .destructive) {
                            do {
                                try store.removePlaces()
                                reader.reload()
                                store.refreshPlaces()
                                name = ""
                                failure = nil
                            } catch { failure = "消せませんでした" }
                        }
                    }
            }
        } header: {
            Text("よく行く場所")
        } footer: {
            Text("電話に出やすい場所をこのiPhoneで覚えます。\(SettingsCopy.placeDetails)")
        }
        .listRowBackground(Theme.surface2)
        .onAppear { reader.refresh() }
    }
}
