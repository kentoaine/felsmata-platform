import SwiftUI

private extension WatchModel.RecordingError {
    var symbol: String {
        switch self {
        case .micDenied: "mic.slash"
        case .sessionFailed: "exclamationmark.triangle"
        case .transferUnavailable, .phoneRequired: "iphone.slash"
        case .expired: "clock"
        }
    }

    var text: String {
        switch self {
        case .micDenied: "Watch のマイクを許可してください"
        case .sessionFailed: "録音を始められませんでした"
        case .transferUnavailable: "録音を送れませんでした"
        case .phoneRequired: "iPhone で FELSMATA を開いてください"
        case .expired: "録音の確認期限が過ぎました"
        }
    }
}

struct WatchRecordView: View {
    @Environment(WatchModel.self) private var model
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced
    let close: () -> Void
    private static let levels: [CGFloat] = [0.3, 0.7, 0.45, 0.9, 0.6, 0.35, 0.8, 0.5, 0.65]

    var body: some View {
        Group {
            switch model.recordPhase {
            case .idle, .sendingSelection: ProgressView().tint(Theme.lavender)
            case .recording(let start, let segment): recording(start.startedAt, segment: segment)
            case .capture(let capture):
                switch capture.phase {
                case .extracting: extracting
                case .checkOnPhone:
                    WatchDoneView(symbol: "iphone", text: "iPhone で確認", close: close)
                case .transferFailed:
                    WatchDoneView(symbol: "iphone.slash", text: "録音を送れませんでした") { finish() }
                case .result(.success): review
                case .result(let outcome):
                    WatchDoneView(symbol: outcome.symbol, text: capture.displayText, close: close)
                }
            case .selectionSent:
                WatchDoneView(symbol: "checkmark", text: "選択を iPhone に送りました") { finish() }
            case .checkSelectionOnPhone:
                WatchDoneView(symbol: "iphone", text: "iPhone で確認") { finish() }
            case .failed(let error):
                WatchDoneView(symbol: error.symbol, text: error.text) { finish() }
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

    private func recording(_ startedAt: Date, segment: Int) -> some View {
        TimelineView(.periodic(from: startedAt, by: isLuminanceReduced ? 10 : 0.5)) { context in
            let elapsed = max(0, Int(context.date.timeIntervalSince(startedAt)))
            let ticks = max(0, Int(context.date.timeIntervalSince(startedAt) * 2))
            VStack(spacing: 8) {
                Label(segment > 1 ? "録音中（\(segment)本目）" : "録音中", systemImage: "mic.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.lavender)
                Text(clock(elapsed))
                    .font(.system(size: 38, weight: .bold))
                    .monospacedDigit()
                if !isLuminanceReduced {
                    HStack(alignment: .center, spacing: 4) {
                        ForEach(0..<Self.levels.count, id: \.self) { index in
                            Capsule()
                                .fill(Theme.lavender)
                                .frame(width: 5, height: 30 * Self.levels[(index + ticks) % Self.levels.count])
                        }
                    }
                    .frame(height: 30)
                    .animation(.easeInOut(duration: 0.4), value: ticks)
                    .accessibilityHidden(true)
                }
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
                            Text(item.title)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(isOn ? .white : Theme.text3)
                                .lineLimit(2)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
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
                .padding(.top, 4)
            }
            .padding(.horizontal, 4)
        }
    }
}
