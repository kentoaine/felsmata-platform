import SwiftUI

@main
struct FELSMATAWatchApp: App {
    private let model = WatchModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            WatchHomeView()
                .environment(model)
                .preferredColorScheme(.dark)
                .tint(Theme.action)
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { model.checkTimeout() }
                }
        }
    }
}

struct WatchHomeView: View {
    @Environment(WatchModel.self) private var model
    @State private var recording = false

    private var calling: Binding<Bool> {
        Binding(get: { model.call.phase != .idle }, set: { _ in })
    }

    var body: some View {
        VStack(spacing: 6) {
            if let label = model.captureLabel {
                Button { recording = true } label: {
                    VStack(spacing: 2) {
                        face.frame(height: 42)
                        Label(label, systemImage: "waveform")
                            .font(.caption2)
                            .foregroundStyle(Theme.text2)
                    }
                }
                .buttonStyle(.plain)
            } else {
                face.frame(height: 62)
            }
            VStack(spacing: 1) {
                Label("いまやる", systemImage: "scope")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Theme.action)
                Text(model.nowTask ?? "—")
                    .font(.system(size: 15, weight: .bold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            Spacer(minLength: 2)
            HStack(spacing: 14) {
                WatchRoundButton(symbol: "mic.fill", label: "録音する", size: 62,
                                 background: Theme.lavender, foreground: .black) {
                    recording = true
                    Task { await model.startRecording() }
                }
                WatchRoundButton(symbol: "phone.fill", label: "通話する", size: 62,
                                 background: Theme.fill, foreground: .white) { model.send(.startCall) }
            }
        }
        .padding(.horizontal, 6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .fullScreenCover(isPresented: $recording) { WatchRecordView { recording = false } }
        .fullScreenCover(isPresented: calling) { WatchCallView() }
    }

    private var face: some View {
        Image("face_neutral").resizable().scaledToFit().accessibilityHidden(true)
    }
}

struct WatchRoundButton: View {
    let symbol: String
    let label: String
    var size: CGFloat = 48
    var background: Color = Theme.surface2
    var foreground: Color = Theme.text2
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size * 0.4, weight: .semibold))
                .foregroundStyle(foreground)
                .frame(width: size, height: size)
                .background(background, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

struct WatchDoneView: View {
    let symbol: String
    let text: String
    let close: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.system(size: 30, weight: .bold))
                .foregroundStyle(Theme.action)
                .frame(width: 64, height: 64)
                .background(Theme.action.opacity(0.16), in: Circle())
            Text(text)
                .font(.system(size: 15, weight: .semibold))
                .multilineTextAlignment(.center)
            Button("OK", action: close)
                .tint(Theme.fill)
        }
        .padding(.horizontal, 8)
    }
}

struct WatchCallView: View {
    @Environment(WatchModel.self) private var model

    private static let groups: [(wire: String, name: String, symbol: String, color: Color)] = [
        ("task", "タスク候補", "checkmark.square", Theme.action),
        ("plan", "計画の変更案", "arrow.left.arrow.right", Theme.blue),
        ("memory", "覚えておくこと", "lock", Theme.lavender),
    ]

    var body: some View {
        Group {
            switch model.call.phase {
            case .connecting, .talking, .idle: talking
            case .wrappingUp:
                VStack(spacing: 10) {
                    ProgressView().tint(Theme.action)
                    Text("まとめています").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.text2)
                }
            case .review: summary
            case .failed:
                WatchDoneView(symbol: "iphone.slash", text: "iPhone につながらない") { model.send(.closeCall) }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }

    private var talking: some View {
        let aiTalking = model.call.aiTalking
        return VStack(spacing: 4) {
            Image(aiTalking ? "face_smile" : "face_neutral")
                .resizable()
                .scaledToFit()
                .padding(11)
                .overlay(Circle().stroke(Theme.spectrum, lineWidth: 3).opacity(aiTalking ? 1 : 0))
                .overlay(Circle().stroke(Theme.line, lineWidth: 2).opacity(aiTalking ? 0 : 1))
                .scaleEffect(aiTalking ? 1 : 0.92)
                .animation(.spring(duration: 0.35), value: aiTalking)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityHidden(true)

            HStack(spacing: 6) {
                Image(systemName: model.call.phase == .connecting ? "antenna.radiowaves.left.and.right" : aiTalking ? "waveform" : "ear")
                    .foregroundStyle(aiTalking ? Theme.action : Theme.text3)
                if let since = model.talkingSince, model.call.phase == .talking {
                    Text(since, style: .timer)
                        .monospacedDigit()
                        .foregroundStyle(Theme.text2)
                }
            }
            .font(.system(size: 13, weight: .semibold))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(aiTalking ? "話しています" : "聞いています")
            .padding(.bottom, 2)

            HStack(spacing: 10) {
                WatchRoundButton(symbol: model.call.micOn ? "mic.fill" : "mic.slash.fill", label: "マイク", size: 36,
                                 foreground: model.call.micOn ? Theme.text2 : Theme.text3) { model.send(.toggleMic) }
                WatchRoundButton(symbol: "phone.down.fill", label: "通話を終える", size: 44,
                                 background: Theme.caution, foreground: .white) { model.send(.endCall) }
                Text("\(model.call.caught.count)")
                    .font(.system(size: 16, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(model.call.caught.isEmpty ? Theme.text3 : Theme.action)
                    .frame(width: 36, height: 36)
                    .background(Theme.surface2, in: Circle())
                    .contentTransition(.numericText())
                    .accessibilityLabel("拾った項目 \(model.call.caught.count)件")
            }
        }
        .padding(.horizontal, 6)
        .padding(.top, 22)
        .ignoresSafeArea(edges: .top)
    }

    private var summary: some View {
        ScrollView {
            VStack(spacing: 6) {
                Text(model.call.itemCount == 0 ? "おつかれさま" : "反映する？")
                    .font(.system(size: 17, weight: .bold))
                    .frame(maxWidth: .infinity, alignment: .leading)
                ForEach(Self.groups, id: \.wire) { group in
                    let count = model.call.caught.filter { $0 == group.wire }.count
                    HStack(spacing: 8) {
                        Image(systemName: group.symbol)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(group.color)
                            .frame(width: 22)
                        Text(group.name)
                            .font(.system(size: 14, weight: .semibold))
                        Spacer(minLength: 0)
                        Text("\(count)")
                            .font(.system(size: 17, weight: .bold))
                            .monospacedDigit()
                            .foregroundStyle(count == 0 ? Theme.text3 : .white)
                    }
                    .padding(.horizontal, 10)
                    .frame(height: 38)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityElement(children: .combine)
                }
                Button {
                    model.send(.applyCall)
                } label: {
                    Label("\(model.call.itemCount)", systemImage: "checkmark")
                        .font(.system(size: 16, weight: .bold))
                        .monospacedDigit()
                }
                .tint(Theme.fill)
                .disabled(model.call.itemCount == 0)
                .accessibilityLabel("\(model.call.itemCount)件を反映")
                Label("ひとつずつ選ぶなら iPhone で", systemImage: "iphone")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .padding(.top, 2)
            }
            .padding(.horizontal, 4)
        }
    }
}

struct WatchRecordView: View {
    @Environment(WatchModel.self) private var model
    let close: () -> Void
    private static let levels: [CGFloat] = [0.3, 0.7, 0.45, 0.9, 0.6, 0.35, 0.8, 0.5, 0.65]

    var body: some View {
        Group {
            switch model.recordPhase {
            case .idle, .sendingSelection: ProgressView().tint(Theme.lavender)
            case .recording(let startedAt): recording(startedAt)
            case .capture(let capture):
                switch capture.phase {
                case .extracting: extracting
                case .checkOnPhone:
                    WatchDoneView(symbol: "iphone", text: "iPhone で確認", close: close)
                case .transferFailed:
                    WatchDoneView(symbol: "iphone.slash", text: "録音を送れませんでした") { finish() }
                case .result(.success): review
                case .result(let outcome):
                    WatchDoneView(symbol: outcome.symbol, text: outcome.text, close: close)
                }
            case .selectionSent:
                WatchDoneView(symbol: "checkmark", text: "選択を iPhone に送りました") { finish() }
            case .checkSelectionOnPhone:
                WatchDoneView(symbol: "iphone", text: "iPhone で確認") { finish() }
            case .failed:
                WatchDoneView(symbol: "exclamationmark.triangle", text: "録音を送れなかった") { finish() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }

    private func finish() {
        model.resetRecording()
        close()
    }

    private func recording(_ startedAt: Date) -> some View {
        TimelineView(.periodic(from: startedAt, by: 0.5)) { context in
            let ticks = Int(context.date.timeIntervalSince(startedAt) * 2)
            VStack(spacing: 8) {
                Label("録音中", systemImage: "mic.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.lavender)
                Text(clock(max(0, ticks / 2)))
                    .font(.system(size: 38, weight: .bold))
                    .monospacedDigit()
                HStack(alignment: .center, spacing: 4) {
                    ForEach(0..<Self.levels.count, id: \.self) { index in
                        Capsule()
                            .fill(Theme.lavender)
                            .frame(width: 5, height: 30 * Self.levels[(index + max(0, ticks)) % Self.levels.count])
                    }
                }
                .frame(height: 30)
                .animation(.easeInOut(duration: 0.4), value: ticks)
                .accessibilityHidden(true)
                WatchRoundButton(symbol: "stop.fill", label: "録音を終える", size: 52,
                                 background: Theme.caution, foreground: .white) { model.stopRecording() }
            }
        }
    }

    private var extracting: some View {
        VStack(spacing: 10) {
            Image("face_smile")
                .resizable()
                .scaledToFit()
                .frame(height: 64)
                .accessibilityHidden(true)
            ProgressView()
                .tint(Theme.lavender)
            Text("タスクを探しています")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text2)
            Button("閉じる", action: close)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .buttonStyle(.plain)
        }
    }

    private var review: some View {
        ScrollView {
            VStack(spacing: 6) {
                Label("Inbox に \(model.candidates.count)件", systemImage: "tray.and.arrow.down")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Theme.action)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ForEach(model.candidates) { item in
                    let isOn = model.kept.contains(item.id)
                    Button {
                        if isOn { model.kept.remove(item.id) } else { model.kept.insert(item.id) }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: isOn ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 20))
                                .foregroundStyle(isOn ? Theme.action : Theme.text3)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.title)
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundStyle(isOn ? .white : Theme.text3)
                                    .lineLimit(2)
                                if let minutes = item.minutes {
                                    Text("\(minutes)分")
                                        .font(.system(size: 12, weight: .semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(Theme.text3)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .disabled(!model.isReachable)
                    .accessibilityAddTraits(isOn ? .isSelected : [])
                }
                Button {
                    if model.kept.count == model.candidates.count {
                        finish()
                    } else {
                        model.confirmCandidates(keeping: model.kept)
                    }
                } label: {
                    Label("\(model.kept.count)", systemImage: "checkmark")
                        .font(.system(size: 16, weight: .bold))
                        .monospacedDigit()
                }
                .tint(Theme.fill)
                .disabled(model.kept.isEmpty)
                .accessibilityLabel("\(model.kept.count)件を Inbox に残す")
                Button(model.isReachable ? "すべて外す" : "iPhone で確認") {
                    if model.isReachable {
                        model.confirmCandidates(keeping: [])
                    } else {
                        finish()
                    }
                }
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .buttonStyle(.plain)
                .padding(.top, 2)
            }
            .padding(.horizontal, 4)
        }
    }
}
