import Combine
import SwiftUI

private struct Candidate: Identifiable {
    let id = UUID()
    let title: String
    let minutes: Int
    var on = true
}

struct WatchRecordView: View {
    private enum Phase {
        case recording, extracting, review, sent
    }

    @Environment(\.dismiss) private var dismiss
    @State private var phase = Phase.recording
    @State private var ticks = 0
    @State private var waited = 0
    @State private var items = [
        Candidate(title: "研究室の資料を確認", minutes: 20),
        Candidate(title: "MTGの日程を返信", minutes: 5),
        Candidate(title: "レポートのデータ整理", minutes: 30),
    ]
    private let tick = Timer.publish(every: 0.5, on: .main, in: .common).autoconnect()
    private static let levels: [CGFloat] = [0.3, 0.7, 0.45, 0.9, 0.6, 0.35, 0.8, 0.5, 0.65]

    var body: some View {
        Group {
            switch phase {
            case .recording: recording
            case .extracting: extracting
            case .review: review
            case .sent:
                WatchDoneView(symbol: "tray.and.arrow.down", text: "Inbox に \(items.filter(\.on).count)件") { dismiss() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(phase == .recording ? .visible : .hidden, for: .navigationBar)
        .onReceive(tick) { _ in
            switch phase {
            case .recording: ticks += 1
            case .extracting:
                waited += 1
                if waited >= 3 { withAnimation(.easeOut(duration: 0.2)) { phase = .review } }
            case .review, .sent: break
            }
        }
    }

    private var recording: some View {
        VStack(spacing: 8) {
            Label("録音中", systemImage: "mic.fill")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.lavender)
            Text(clock(ticks / 2))
                .font(.system(size: 38, weight: .bold))
                .monospacedDigit()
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
            WatchRoundButton(symbol: "stop.fill", label: "録音を終える", size: 52,
                             background: Theme.caution, foreground: .white) {
                withAnimation(.easeOut(duration: 0.2)) { phase = .extracting }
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
        }
    }

    private var review: some View {
        let count = items.filter(\.on).count
        return ScrollView {
            VStack(spacing: 6) {
                Label("タスク候補", systemImage: "checkmark.square")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Theme.action)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ForEach($items) { $item in
                    Button {
                        item.on.toggle()
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: item.on ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 20))
                                .foregroundStyle(item.on ? Theme.action : Theme.text3)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.title)
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundStyle(item.on ? .white : Theme.text3)
                                    .lineLimit(2)
                                Text("\(item.minutes)分")
                                    .font(.system(size: 12, weight: .semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(Theme.text3)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(item.on ? .isSelected : [])
                }
                Button {
                    withAnimation(.easeOut(duration: 0.2)) { phase = .sent }
                } label: {
                    Label("\(count)", systemImage: "checkmark")
                        .font(.system(size: 16, weight: .bold))
                        .monospacedDigit()
                }
                .tint(Theme.fill)
                .disabled(count == 0)
                .accessibilityLabel("\(count)件を Inbox に入れる")
                Button("しない") { dismiss() }
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text3)
                    .buttonStyle(.plain)
                    .padding(.top, 2)
            }
            .padding(.horizontal, 4)
        }
    }
}
