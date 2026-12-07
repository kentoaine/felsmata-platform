import Combine
import SwiftUI

private enum Caught: String, CaseIterable {
    case task = "タスク候補", plan = "計画の変更案", memory = "覚えておくこと"

    var symbol: String {
        switch self {
        case .task: "checkmark.square"
        case .plan: "arrow.left.arrow.right"
        case .memory: "lock"
        }
    }

    var color: Color {
        switch self {
        case .task: Theme.action
        case .plan: Theme.blue
        case .memory: Theme.lavender
        }
    }
}

struct WatchCallView: View {
    private enum Phase {
        case talking, summary, done
    }

    private static let turns: [(fromAI: Bool, caught: Caught?)] = [
        (true, nil), (false, .memory), (true, .plan), (false, .task), (true, nil),
    ]

    @Environment(\.dismiss) private var dismiss
    @State private var phase = Phase.talking
    @State private var seconds = 0
    @State private var step = 0
    @State private var caught: [Caught] = []
    @State private var micOn = true
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    private var aiTalking: Bool { Self.turns[max(step - 1, 0)].fromAI && step < Self.turns.count }

    var body: some View {
        Group {
            switch phase {
            case .talking: talking
            case .summary: summary
            case .done:
                WatchDoneView(symbol: "checkmark", text: "\(caught.count)件を反映") { dismiss() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .onAppear(perform: say)
        .onReceive(tick) { _ in
            guard phase == .talking else { return }
            seconds += 1
            if seconds.isMultiple(of: 4) { say() }
        }
    }

    private var talking: some View {
        VStack(spacing: 4) {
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
                Image(systemName: aiTalking ? "waveform" : "ear")
                    .foregroundStyle(aiTalking ? Theme.action : Theme.text3)
                Text(clock(seconds))
                    .monospacedDigit()
                    .foregroundStyle(Theme.text2)
            }
            .font(.system(size: 13, weight: .semibold))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(aiTalking ? "話しています" : "聞いています")
            .padding(.bottom, 2)

            HStack(spacing: 10) {
                WatchRoundButton(symbol: micOn ? "mic.fill" : "mic.slash.fill", label: "マイク", size: 36,
                                 foreground: micOn ? Theme.text2 : Theme.text3) { micOn.toggle() }
                WatchRoundButton(symbol: "phone.down.fill", label: "通話を終える", size: 44,
                                 background: Theme.caution, foreground: .white) {
                    withAnimation(.easeOut(duration: 0.2)) { phase = .summary }
                }
                Text("\(caught.count)")
                    .font(.system(size: 16, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(caught.isEmpty ? Theme.text3 : Theme.action)
                    .frame(width: 36, height: 36)
                    .background(Theme.surface2, in: Circle())
                    .contentTransition(.numericText())
                    .accessibilityLabel("拾った項目 \(caught.count)件")
            }
        }
        .padding(.horizontal, 6)
        .padding(.top, 22)
        .ignoresSafeArea(edges: .top)
    }

    private var summary: some View {
        ScrollView {
            VStack(spacing: 6) {
                Text("反映する？")
                    .font(.system(size: 17, weight: .bold))
                    .frame(maxWidth: .infinity, alignment: .leading)
                ForEach(Caught.allCases, id: \.self) { group in
                    let count = caught.filter { $0 == group }.count
                    HStack(spacing: 8) {
                        Image(systemName: group.symbol)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(group.color)
                            .frame(width: 22)
                        Text(group.rawValue)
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
                    withAnimation(.easeOut(duration: 0.2)) { phase = .done }
                } label: {
                    Label("\(caught.count)", systemImage: "checkmark")
                        .font(.system(size: 16, weight: .bold))
                        .monospacedDigit()
                }
                .tint(Theme.fill)
                .disabled(caught.isEmpty)
                .accessibilityLabel("\(caught.count)件を反映")
                Button {
                    dismiss()
                } label: {
                    Label("あとで iPhone で", systemImage: "iphone")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                }
                .buttonStyle(.plain)
                .padding(.top, 2)
            }
            .padding(.horizontal, 4)
        }
    }

    private func say() {
        guard step < Self.turns.count else { return }
        let entry = Self.turns[step]
        withAnimation(.easeOut(duration: 0.25)) {
            step += 1
            if let group = entry.caught { caught.append(group) }
        }
    }
}
