import AVFAudio
import SwiftUI

/// はじめての起動で、選べば済むことをキャラクターと会話するように決める。話した方が早いことは、最後の電話で聞く。
struct OnboardingView: View {
    @Environment(Store.self) private var store

    enum Step: Int, CaseIterable {
        case welcome, about, sleep, calls, permissions, categories, tasks, finish
    }

    static let lifestyles = ["学生", "大学院生", "会社員", "フリーランス", "その他"]
    static let categoryOptions = ["授業", "研究", "就活", "仕事", "バイト", "サークル", "家のこと"]

    @State private var step: Step = .welcome
    @State private var nickname = ""
    @State private var lifestyle: String?
    @State private var wake = ClockTime.date(minutes: 450)
    @State private var bed = ClockTime.date(minutes: 0)
    @State private var morningOn = true
    @State private var morning = ClockTime.date(minutes: 480)
    @State private var eveningOn = true
    @State private var evening = ClockTime.date(minutes: 1320)
    @State private var chosenCategories: Set<String> = []
    @State private var granted: Set<String> = []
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
                        .id(step)
                    Image(character)
                        .resizable()
                        .scaledToFit()
                        .frame(width: step == .welcome || step == .finish ? 200 : 130, height: step == .welcome || step == .finish ? 200 : 130)
                        .accessibilityHidden(true)
                    content
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity)
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
            footer
        }
        .screenBackground()
        .animation(.easeOut(duration: 0.2), value: step)
    }

    private var header: some View {
        HStack(spacing: 12) {
            Button { move(-1) } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(width: 44, height: 44)
            }
            .opacity(step == .welcome ? 0 : 1)
            .disabled(step == .welcome)
            .accessibilityLabel("戻る")
            HStack(spacing: 4) {
                ForEach(Step.allCases, id: \.self) { item in
                    Capsule()
                        .fill(item.rawValue <= step.rawValue ? Theme.action : Color(hex: 0x3A3D45))
                        .frame(width: item == step ? 22 : 8, height: 6)
                }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement()
            .accessibilityValue("\(step.rawValue + 1) / \(Step.allCases.count)")
            Color.clear.frame(width: 44, height: 44)
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }

    private var footer: some View {
        Button {
            if step == .finish { Task { await finish() } } else { move(1) }
        } label: {
            HStack(spacing: 8) {
                if saving { ProgressView().tint(.white) } else if step == .finish { Image(systemName: "phone.fill") }
                Text(step == .welcome ? "よろしくね" : step == .finish ? "電話で話す" : "つぎへ")
            }
            .font(.system(size: 17, weight: .bold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 54)
            .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        }
        .disabled(saving || (step == .about && lifestyle == nil))
        .opacity(step == .about && lifestyle == nil ? 0.4 : 1)
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
        .accessibilityIdentifier("onboarding-next")
    }

    private var line: String {
        let you = nickname.trimmingCharacters(in: .whitespaces).isEmpty ? "きみ" : nickname
        switch step {
        case .welcome: return "はじめまして。やることと暮らしのリズム、一緒に整えよう。"
        case .about: return "なんて呼べばいい？"
        case .sleep: return "\(you)の寝る時刻と起きる時刻は？"
        case .calls: return "朝と夜、電話していい？"
        case .permissions: return "つなぐと、ちょうどいい計画が作れるよ。"
        case .categories: return "どんなことに時間を使ってる？"
        case .tasks: return "いま使っているタスク管理があれば、持ってこよう。"
        case .finish: return "あとは電話で。いま抱えていることを3分だけ聞かせて。"
        }
    }

    private var character: String {
        switch step {
        case .welcome, .finish: "full_cheer"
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
                feature("timer", "25分ずつ、すぐ始められる")
                feature("waveform.path.ecg", "余裕に合わせて組み直す")
            }
        case .about:
            VStack(alignment: .leading, spacing: 14) {
                TextField("呼び名", text: $nickname)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.system(size: 17, weight: .semibold))
                    .padding(.horizontal, 16)
                    .frame(height: 52)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 14))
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
                callRow("sun.max", "朝", isOn: $morningOn, time: $morning)
                callRow("moon", "夜", isOn: $eveningOn, time: $evening)
            }
        case .permissions:
            VStack(spacing: 10) {
                permission("bell", "通知") { await FocusReminders.requestAccess() }
                permission("heart", "ヘルスケア") { (try? await HealthReader().requestAccess()) != nil }
                permission("calendar", "カレンダー") { await CalendarReader().requestAccess() }
                permission("mic", "マイク") { await AVAudioApplication.requestRecordPermission() }
            }
        case .categories:
            ChipFlow(options: Self.categoryOptions, selected: chosenCategories) { name in
                if chosenCategories.contains(name) { chosenCategories.remove(name) } else if chosenCategories.count < 6 { chosenCategories.insert(name) }
            }
        case .tasks:
            TaskImportView()
        case .finish:
            VStack(spacing: 10) {
                summary("person", nickname.isEmpty ? "—" : nickname)
                summary("bed.double", "\(ClockTime.text(bed)) – \(ClockTime.text(wake))")
                summary("phone", [morningOn ? ClockTime.text(morning) : nil, eveningOn ? ClockTime.text(evening) : nil].compactMap { $0 }.joined(separator: "・"))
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
        .padding(.vertical, 14)
        .card()
    }

    private func callRow(_ symbol: String, _ title: String, isOn: Binding<Bool>, time: Binding<Date>) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.action)
                .frame(width: 36, height: 36)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 10))
            Text(title).font(.system(size: 16, weight: .bold))
            Spacer()
            if isOn.wrappedValue {
                DatePicker(title, selection: time, displayedComponents: .hourAndMinute).labelsHidden()
            }
            Toggle(title, isOn: isOn).labelsHidden().tint(Theme.fill)
        }
        .padding(.horizontal, 14)
        .frame(height: 64)
        .card()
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
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 10))
                Text(title).font(.system(size: 16, weight: .bold)).foregroundStyle(.white)
                Spacer()
                Image(systemName: granted.contains(title) ? "checkmark.circle.fill" : "plus.circle")
                    .font(.system(size: 22))
                    .foregroundStyle(granted.contains(title) ? Theme.action : Theme.text3)
            }
            .padding(.horizontal, 14)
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
        .padding(.horizontal, 14)
        .frame(height: 50)
        .card()
    }

    private func move(_ delta: Int) {
        if let next = Step(rawValue: step.rawValue + delta) { step = next }
    }

    private func finish() async {
        saving = true
        defer { saving = false }
        let patch = ProfilePatch(
            displayName: nickname.trimmingCharacters(in: .whitespaces),
            lifeContext: lifestyle ?? "",
            bedtimeMinutes: ClockTime.bedtimeMinutes(bed),
            wakeMinutes: min(720, max(240, ClockTime.minutes(wake))),
            morningCallMinutes: .some(morningOn ? min(780, max(240, ClockTime.minutes(morning))) : nil),
            eveningCallMinutes: .some(eveningOn ? ClockTime.eveningMinutes(evening) : nil),
            onboarded: true,
            categories: Self.categoryOptions.filter(chosenCategories.contains).enumerated().map { index, name in
                .init(name: name, color: TaskMapping.palette[index % TaskMapping.palette.count])
            })
        do {
            try await store.update(patch)
            await store.refreshDay()
            store.startCall(.manual)
        } catch {
            failed = true
        }
    }
}

enum ClockTime {
    static func date(minutes: Int, calendar: Calendar = .current) -> Date {
        calendar.startOfDay(for: .now).addingTimeInterval(TimeInterval((minutes % 1440) * 60))
    }

    static func minutes(_ date: Date, calendar: Calendar = .current) -> Int {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }

    /// 就寝は 20:00〜翌 4:00 の範囲で、深夜 0 時以降を 24 時間より先の分として表す。
    static func bedtimeMinutes(_ date: Date) -> Int {
        let value = minutes(date)
        return min(1680, max(1200, value < 720 ? value + 1440 : value))
    }

    /// 夜の電話は 18:00〜翌 2:00。
    static func eveningMinutes(_ date: Date) -> Int {
        let value = minutes(date)
        return min(1560, max(1080, value < 720 ? value + 1440 : value))
    }

    static func text(_ date: Date) -> String {
        let value = minutes(date)
        return String(format: "%d:%02d", value / 60, value % 60)
    }

    static func text(minutes: Int) -> String {
        String(format: "%d:%02d", (minutes % 1440) / 60, minutes % 60)
    }
}

struct ChipFlow: View {
    let options: [String]
    let selected: Set<String>
    let tap: (String) -> Void

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(options, id: \.self) { option in
                let isOn = selected.contains(option)
                Button { tap(option) } label: {
                    Text(option)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(isOn ? .white : Theme.text2)
                        .padding(.horizontal, 16)
                        .frame(height: 42)
                        .background(isOn ? Theme.action.opacity(0.2) : .clear, in: Capsule())
                        .overlay(Capsule().stroke(isOn ? Theme.action.opacity(0.9) : Theme.line))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isOn ? .isSelected : [])
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? rows.map(\.width).max() ?? 0, height: rows.last.map { $0.y + $0.height } ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: bounds.minY + row.y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [(indices: [Int], y: CGFloat, width: CGFloat, height: CGFloat)] {
        var rows: [(indices: [Int], y: CGFloat, width: CGFloat, height: CGFloat)] = []
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if var last = rows.last, last.width + spacing + size.width <= width {
                last.indices.append(index)
                last.width += spacing + size.width
                last.height = max(last.height, size.height)
                rows[rows.count - 1] = last
            } else {
                let y = rows.last.map { $0.y + $0.height + spacing } ?? 0
                rows.append(([index], y, size.width, size.height))
            }
        }
        return rows
    }
}
