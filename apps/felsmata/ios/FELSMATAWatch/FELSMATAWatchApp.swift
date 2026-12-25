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
            } else if model.phoneSpeechReady == false {
                VStack(spacing: 2) {
                    face.frame(height: 42)
                    Label("iPhone で音声認識を確認", systemImage: "iphone")
                        .font(.caption2)
                        .foregroundStyle(Theme.text2)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
            } else {
                face.frame(height: 62)
            }
            VStack(spacing: 1) {
                Label("取り組む行動", systemImage: "scope")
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
            case .review:
                if model.call.requiresPhoneReview == true {
                    Label("iPhone で内容を確認", systemImage: "iphone")
                } else { summary }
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
