import SwiftUI

struct OnboardingView: View {
    @Environment(Store.self) private var store

    var body: some View {
        OnboardingFlow(store: store)
            .id(ObjectIdentifier(store))
            .id(store.profile?.userId)
    }

    enum Step: Int, CaseIterable {
        case welcome, agent, about, sleep, calls, permissions, categories, tasks, finish, quickFinish

        var path: [Step] {
            switch self {
            case .welcome, .agent, .quickFinish: [.welcome, .agent, .quickFinish]
            default: Array(Self.allCases.dropLast())
            }
        }

        var isFinal: Bool { self == .finish || self == .quickFinish }

        func moved(by delta: Int) -> Step {
            guard let index = path.firstIndex(of: self), path.indices.contains(index + delta) else { return self }
            return path[index + delta]
        }

        func canContinue(lifestyle: String?) -> Bool {
            self != .about || lifestyle != nil
        }

        func completion(using manualSettings: @autoclosure () -> ProfilePatch) -> ProfilePatch? {
            switch self {
            case .quickFinish: ProfilePatch(onboarded: true)
            case .finish: manualSettings()
            default: nil
            }
        }
    }
}

private struct OnboardingFlow: View {
    typealias Step = OnboardingView.Step
    let store: Store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    static let lifestyles = ["学生", "大学院生", "会社員", "フリーランス", "その他"]
    static let categoryOptions = ["授業", "研究", "就活", "仕事", "バイト", "サークル", "家のこと"]

    @State private var step: Step = .welcome
    @State private var nickname = ""
    @State private var lifestyle: String?
    @State private var wake = ClockTime.date(minutes: 450)
    @State private var bed = ClockTime.date(minutes: 0)
    @State private var rings = false
    @State private var morning = CallTimeSetting(.morning)
    @State private var evening = CallTimeSetting(.evening)
    @State private var chosenCategories: Set<String> = []
    @State private var granted: Set<String> = []
    @State private var remindersEnabled = false
    @State private var saving = false
    @State private var failed = false

    private var sleepMinutes: Int {
        (ClockTime.minutes(wake) - ClockTime.bedtimeMinutes(bed) + 2880) % 1440
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(spacing: 14) {
                    BubbleText(text: failed ? "保存できなかった。もう一度。" : line)
                        .multilineTextAlignment(.center)
                    Image(character)
                        .resizable()
                        .scaledToFit()
                        .frame(height: step == .welcome || step.isFinal ? 200 : 130)
                        .accessibilityHidden(true)
                    content
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity)
            }
            .id(step)
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
            footer
        }
        .screenBackground()
        .onChange(of: step) { failed = false }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: step)
    }

    private var header: some View {
        HStack(spacing: 12) {
            Button { step = step.moved(by: -1) } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(width: 44, height: 44)
            }
            .opacity(step == .welcome ? 0 : 1)
            .disabled(step == .welcome || saving)
            .accessibilityLabel("戻る")
            HStack(spacing: 4) {
                ForEach(step.path, id: \.self) { item in
                    Capsule()
                        .fill(item.rawValue <= step.rawValue ? Theme.action : Theme.track)
                        .frame(width: item == step ? 22 : 8, height: 6)
                }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement()
            .accessibilityLabel("初回設定の進み具合")
            .accessibilityValue("\((step.path.firstIndex(of: step) ?? 0) + 1) / \(step.path.count)")
            Color.clear.frame(width: 44, height: 44)
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }

    @ViewBuilder private var footer: some View {
        if step != .agent {
            VStack(spacing: 4) {
                if step.isFinal {
                    let destination = store.tab == .tasks ? "タスクへ" : "ホームへ"
                    PrimaryButton(step == .finish ? "設定を保存して\(destination)" : destination, symbol: "checkmark") {
                        save(startCall: false)
                    }
                    .accessibilityIdentifier("onboarding-finish-without-call")
                    Button {
                        save(startCall: true)
                    } label: {
                        Label("電話で話す", systemImage: "phone.fill").frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("onboarding-call")
                } else {
                    PrimaryButton(step == .welcome ? "よろしくね" : "つぎへ", symbol: "arrow.right") {
                        advance()
                    }
                    .dimmedWhenDisabled(!step.canContinue(lifestyle: lifestyle))
                    .accessibilityIdentifier("onboarding-next")
                }
                if saving { ProgressView("確認中") }
            }
            .disabled(saving)
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
        }
    }

    private var line: String {
        let you = nickname.trimmingCharacters(in: .whitespaces).isEmpty ? "きみ" : nickname
        switch step {
        case .welcome: return "はじめまして。やることと暮らしのリズム、一緒に整えよう。"
        case .agent: return "いつものAIと一緒に、やることを見つけようか？"
        case .about: return "なんて呼べばいい？"
        case .sleep: return "\(you)の寝る時刻と起きる時刻は？"
        case .calls: return "こっちから電話を鳴らしていい？"
        case .permissions: return "つなぐと、ちょうどいい計画が作れるよ。"
        case .categories: return "どんなことに時間を使ってる？"
        case .tasks: return "いまの仕事を持ってこよう。「つぎへ」でスキップできるよ。"
        case .finish: return "この設定で始めようか？"
        case .quickFinish: return "このまま始められるよ。話したくなったら、いつでも電話してね。"
        }
    }

    private var character: String {
        switch step {
        case .welcome, .finish, .quickFinish: "full_cheer"
        case .sleep: "full_sleep"
        case .categories, .tasks: "full_think"
        default: "full_neutral"
        }
    }

    @ViewBuilder private var content: some View {
        switch step {
        case .welcome:
            VStack(spacing: 10) {
                feature("phone.fill", "話すだけで計画ができる")
                feature("checklist", TaskCopy.onboarding)
                feature("waveform.path.ecg", "余裕に合わせて組み直す")
            }
        case .agent:
            OnboardingAgentStart(finish: { step = .quickFinish }, configure: { step = .about })
        case .about:
            VStack(alignment: .leading, spacing: 14) {
                TextField("呼び名（任意）", text: $nickname)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.system(size: 17, weight: .semibold))
                    .padding(.horizontal, 16)
                    .frame(height: 52)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    .accessibilityIdentifier("onboarding-nickname")
                ChipFlow(options: Self.lifestyles, selected: lifestyle.map { [$0] } ?? []) { lifestyle = $0 }
            }
        case .sleep:
            VStack(spacing: 12) {
                HStack(spacing: 12) {
                    timeTile("moon", "寝る", $bed)
                    timeTile("sun.max", "起きる", $wake)
                }
                Label(String(format: "%d:%02d", sleepMinutes / 60, sleepMinutes % 60), systemImage: "bed.double")
                    .font(.system(size: 22, weight: .bold))
                    .monospacedDigit()
                if sleepMinutes < 360 {
                    Text("6時間より短くなります。計画はこの時刻で作ります。")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                }
            }
        case .calls:
            VStack(spacing: 12) {
                Toggle("電話で鳴らす", isOn: $rings)
                    .font(.system(size: 16, weight: .bold))
                    .tint(Theme.fill)
                    .padding(16)
                    .card()
                if rings {
                    callRow("sun.max", setting: $morning)
                    callRow("moon", setting: $evening)
                }
            }
        case .permissions:
            VStack(spacing: 10) {
                OnboardingReminders(enabled: $remindersEnabled).disabled(saving)
                permission("heart", "ヘルスケア") { (try? await HealthReader().requestAccess()) != nil }
                permission("calendar", "カレンダー") { await CalendarReader().requestAccess() }
                permission("mic", "通話用のマイク") { await CapturePermissions.requestMicrophonePermission() }
                permission("waveform", "Watch 録音の文字起こし") { await WatchLink.shared.requestSpeechAccess() }
                if granted.contains("Watch 録音の文字起こし") || CapturePermissions.isSpeechReady {
                    WatchExtractionToggle().font(.subheadline)
                    Text(SettingsCopy.watchRecording).font(.footnote).foregroundStyle(Theme.text2)
                }
            }
        case .categories:
            ChipFlow(options: Self.categoryOptions, selected: chosenCategories) { name in
                if chosenCategories.contains(name) { chosenCategories.remove(name) } else if chosenCategories.count < 6 { chosenCategories.insert(name) }
            }
        case .tasks:
            TaskImportView()
        case .quickFinish:
            Text("起床・就寝、着信や通知の設定はあとから選べます。")
                .font(.subheadline).foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
        case .finish:
            VStack(spacing: 10) {
                summary("person", nickname.isEmpty ? "—" : nickname)
                summary("bed.double", "\(ClockTime.text(bed)) – \(ClockTime.text(wake))")
                summary("phone", CallTimeSetting.summary(rings: rings, morning, evening))
            }
        }
    }

    private func feature(_ symbol: String, _ title: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: symbol)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Theme.action)
                .frame(width: 44, height: 44)
                .background(Theme.action.opacity(0.14), in: Circle())
            Text(title).font(.system(size: 16, weight: .bold))
            Spacer(minLength: 0)
        }
        .padding(12)
        .card()
    }

    private func timeTile(_ symbol: String, _ title: String, _ selection: Binding<Date>) -> some View {
        VStack(spacing: 8) {
            Label(title, systemImage: symbol)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(Theme.text2)
            DatePicker(title, selection: selection, displayedComponents: .hourAndMinute)
                .labelsHidden()
                .environment(\.locale, Locale(identifier: "ja_JP"))
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 16)
        .card()
    }

    @ViewBuilder
    private func callRow(_ symbol: String, setting: Binding<CallTimeSetting>) -> some View {
        let title = setting.wrappedValue.period.rawValue
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.action)
                .frame(width: 36, height: 36)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            Text(title).font(.system(size: 16, weight: .bold))
            Spacer()
            if setting.wrappedValue.enabled && !setting.wrappedValue.automatic {
                DatePicker(title, selection: setting.time, displayedComponents: .hourAndMinute).labelsHidden()
            }
            Toggle(title, isOn: setting.enabled).labelsHidden().tint(Theme.fill)
        }
        .padding(.horizontal, 16)
        .frame(height: 64)
        .card()
        if setting.wrappedValue.enabled { CallTimeMode(setting: setting) }
    }

    private func permission(_ symbol: String, _ title: String, request: @escaping () async -> Bool) -> some View {
        Button {
            Task { if await request() { granted.insert(title) } }
        } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.action)
                    .frame(width: 36, height: 36)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                Text(title).font(.system(size: 16, weight: .bold)).foregroundStyle(.white)
                Spacer()
                Image(systemName: granted.contains(title) ? "checkmark.circle.fill" : "plus.circle")
                    .font(.system(size: 22))
                    .foregroundStyle(granted.contains(title) ? Theme.action : Theme.text3)
            }
            .padding(.horizontal, 16)
            .frame(height: 60)
            .card()
        }
        .buttonStyle(.plain)
    }

    private func summary(_ symbol: String, _ text: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.text2)
                .frame(width: 30)
            Text(text).font(.system(size: 16, weight: .bold)).monospacedDigit()
            Spacer()
        }
        .padding(.horizontal, 16)
        .frame(height: 50)
        .card()
    }

    private func advance() {
        guard !saving, step.canContinue(lifestyle: lifestyle) else { return }
        if step == .permissions, remindersEnabled {
            saving = true
            Task {
                await store.updateReminderAccess(.request)
                remindersEnabled = false
                saving = false
                step = step.moved(by: 1)
            }
        } else {
            step = step.moved(by: 1)
        }
    }

    private var manualSettings: ProfilePatch {
        var patch = ProfilePatch(
            displayName: nickname.trimmingCharacters(in: .whitespaces),
            lifeContext: lifestyle ?? "",
            bedtimeMinutes: ClockTime.bedtimeMinutes(bed),
            wakeMinutes: min(720, max(240, ClockTime.minutes(wake))),
            onboarded: true,
            categories: Self.categoryOptions.filter(chosenCategories.contains).enumerated().map { index, name in
                .init(name: name, color: Theme.categoryPalette[index % Theme.categoryPalette.count])
            })
        if rings {
            morning.write(to: &patch)
            evening.write(to: &patch)
        }
        patch.ringForCalls = rings
        return patch
    }

    private func save(startCall: Bool) {
        guard !saving, let owner = store.profile?.userId, !store.schedulingStopped,
              let patch = step.completion(using: manualSettings) else { return }
        saving = true
        failed = false
        Task {
            defer { saving = false }
            do {
                try await store.update(patch)
                guard store.profile?.userId == owner, !store.schedulingStopped else { return }
                guard store.profile?.onboardedAt != nil else { failed = true; return }
                if patch.bedtimeMinutes != nil { await store.refreshDay() }
                if startCall, store.profile?.userId == owner, !store.schedulingStopped { store.startCall(.manual) }
            } catch {
                failed = true
            }
        }
    }
}
