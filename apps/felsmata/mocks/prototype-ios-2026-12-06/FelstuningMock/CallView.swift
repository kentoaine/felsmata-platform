import Combine
import SwiftUI

struct CallView: View {
    @State private var inSession = false

    var body: some View {
        VStack(spacing: 36) {
            Spacer()
            BubbleText(text: "5分で今日を整える？")
                .padding(.bottom, -24)
            Image("face_neutral")
                .resizable()
                .scaledToFit()
                .frame(width: 210, height: 210)
                .background(Theme.glow.frame(width: 340, height: 340))
                .accessibilityHidden(true)
            Button {
                inSession = true
            } label: {
                Image(systemName: "phone.fill")
                    .font(.system(size: 32))
                    .foregroundStyle(.white)
                    .frame(width: 84, height: 84)
                    .background(Theme.fill, in: Circle())
            }
            .accessibilityLabel("通話を始める")
            Label("今日 8:12・4分", systemImage: "clock")
                .font(.system(size: 13, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.text3)
            Spacer()
        }
        .frame(maxWidth: .infinity)
        .screenBackground()
        .overlay(alignment: .topTrailing) {
            SettingsButton().padding(.trailing, 20)
        }
        .fullScreenCover(isPresented: $inSession) {
            CallSessionView()
        }
    }
}

private struct Line: Identifiable {
    let id = UUID()
    let fromAI: Bool
    let text: String
}

private enum ReviewGroup: String, CaseIterable {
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

private struct ReviewItem: Identifiable {
    let id = UUID()
    let group: ReviewGroup
    let title: String
    let note: String
    var newTaskMinutes: Int?
    var newCategory: String?
    var on = true
}

private struct CallSessionView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    private static let script: [(fromAI: Bool, text: String, caught: ReviewGroup?)] = [
        (true, "10時半まで30分。見出しだけやる？", nil),
        (false, "昨日あんまり寝られなくて。まだ手がついてない。", .memory),
        (true, "じゃあ見出し3つだけ。本文は13時に回すね。", .plan),
        (false, "それならできそう。あと研究室の資料も確認しないと。", .task),
        (true, "入れておく。就活の話が増えたね。区分を分ける？", nil),
        (false, "分けたい。", .memory),
    ]

    @State private var seconds = 0
    @State private var step = 0
    @State private var lines: [Line] = []
    @State private var micOn = true
    @State private var speakerOn = false
    @State private var reviewing = false
    @State private var caught: [ReviewGroup] = []
    @State private var items: [ReviewItem] = [
        ReviewItem(group: .task, title: "研究室の資料を確認する", note: "20分", newTaskMinutes: 20),
        ReviewItem(group: .plan, title: "スライドの見出しを3つ", note: "今日 10:00・15分"),
        ReviewItem(group: .plan, title: "各スライドの執筆", note: "→ 13:00"),
        ReviewItem(group: .memory, title: "区分「就活」を追加", note: "", newCategory: "就活"),
        ReviewItem(group: .memory, title: "睡眠が短い日は15分から", note: ""),
        ReviewItem(group: .memory, title: "研究室の資料が気がかり", note: ""),
    ]
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    private var aiTalking: Bool { lines.last?.fromAI == true && step < Self.script.count }

    var body: some View {
        Group {
            if reviewing { review } else { talking }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
        .screenBackground()
    }

    private var talking: some View {
        VStack(spacing: 0) {
            Text(clock(seconds))
                .font(.system(size: 17, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.text2)
                .padding(.top, 12)

            Image(aiTalking ? "face_smile" : "face_neutral")
                .resizable()
                .scaledToFit()
                .frame(width: 170, height: 170)
                .padding(15)
                .overlay(Circle().stroke(Theme.spectrum, lineWidth: 2).opacity(aiTalking ? 1 : 0))
                .overlay(Circle().stroke(Theme.line).opacity(aiTalking ? 0 : 1))
                .animation(.easeOut(duration: 0.3), value: aiTalking)
                .padding(.top, 26)
                .accessibilityHidden(true)

            Label(aiTalking ? "話しています" : "聞いています", systemImage: aiTalking ? "waveform" : "ear")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(aiTalking ? Theme.action : Theme.text3)
                .padding(.top, 14)

            Spacer(minLength: 8)

            VStack(spacing: 12) {
                if lines.count > 1 {
                    Text(lines[lines.count - 2].text)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Theme.text3)
                        .lineLimit(2)
                }
                if let line = lines.last {
                    Text(line.text)
                        .font(.system(size: 21, weight: .bold))
                        .lineSpacing(5)
                        .foregroundStyle(line.fromAI ? .white : Theme.text2)
                        .id(line.id)
                        .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 8)

            Spacer(minLength: 8)

            HStack(spacing: 8) {
                ForEach(Array(caught.enumerated()), id: \.offset) { _, group in
                    Image(systemName: group.symbol)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(group.color)
                        .frame(width: 34, height: 34)
                        .background(group.color.opacity(0.16), in: Circle())
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .frame(height: 34)
            .padding(.bottom, 20)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("拾った項目 \(caught.count)件")

            HStack(spacing: 30) {
                RoundButton(symbol: micOn ? "mic.fill" : "mic.slash.fill", label: "マイク",
                            foreground: micOn ? Theme.text2 : Theme.text3) { micOn.toggle() }
                RoundButton(symbol: "phone.down.fill", label: "通話を終える", size: 76,
                            background: Theme.caution, foreground: .white) {
                    withAnimation(.easeOut(duration: 0.25)) { reviewing = true }
                }
                RoundButton(symbol: speakerOn ? "speaker.wave.2.fill" : "speaker.fill", label: "スピーカー",
                            foreground: speakerOn ? Theme.text2 : Theme.text3) { speakerOn.toggle() }
            }
            .frame(height: 88)
        }
        .onAppear(perform: say)
        .onReceive(tick) { _ in
            guard !reviewing else { return }
            seconds += 1
            if seconds.isMultiple(of: 4) { say() }
        }
    }

    private var review: some View {
        VStack(alignment: .leading, spacing: 0) {
            Label(clock(seconds), systemImage: "phone")
                .font(.system(size: 13, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.text3)
                .padding(.top, 16)
            Text("反映する？")
                .font(.system(size: 24, weight: .bold))
                .padding(.top, 10)
                .padding(.bottom, 12)

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(ReviewGroup.allCases, id: \.self) { group in
                        reviewSection(group)
                    }
                }
            }
            .scrollIndicators(.hidden)

            let count = items.filter(\.on).count
            Button(action: apply) {
                Label("\(count)", systemImage: "checkmark")
                    .font(.system(size: 16, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            }
            .disabled(count == 0)
            .opacity(count == 0 ? 0.35 : 1)
            .accessibilityLabel("\(count)件を反映")

            Button("しない") { dismiss() }
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    private func reviewSection(_ group: ReviewGroup) -> some View {
        let firstID = items.first { $0.group == group }?.id
        return VStack(alignment: .leading, spacing: 8) {
            Label(group.rawValue, systemImage: group.symbol)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(group.color)
            VStack(spacing: 0) {
                ForEach($items) { $item in
                    if item.group == group {
                        if item.id != firstID { Divider().overlay(Theme.line) }
                        Toggle(isOn: $item.on) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.title).font(.system(size: 15, weight: .semibold))
                                if !item.note.isEmpty {
                                    Text(item.note)
                                        .font(.system(size: 12, weight: .semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(Theme.text3)
                                }
                            }
                        }
                        .tint(Theme.fill)
                        .frame(minHeight: 56)
                    }
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, 10)
            .card()
        }
    }

    private func say() {
        guard step < Self.script.count else { return }
        let entry = Self.script[step]
        step += 1
        withAnimation(.easeOut(duration: 0.28)) {
            lines.append(Line(fromAI: entry.fromAI, text: entry.text))
            if let group = entry.caught { caught.append(group) }
        }
    }

    private func apply() {
        for item in items where item.on {
            if let minutes = item.newTaskMinutes {
                store.add(title: item.title, minutes: minutes, category: "Lab")
            }
            if let name = item.newCategory {
                store.addCategory(name)
            }
        }
        store.tab = .tasks
        dismiss()
    }
}
