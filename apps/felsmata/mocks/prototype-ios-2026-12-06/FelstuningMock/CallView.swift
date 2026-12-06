import Combine
import SwiftUI

struct CallView: View {
    @State private var inSession = false

    var body: some View {
        VStack(spacing: 36) {
            Spacer()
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

private struct ReviewItem: Identifiable {
    let id = UUID()
    let symbol: String
    let title: String
    let note: String
    var newTaskMinutes: Int?
    var newCategory: String?
    var on = true
}

private struct CallSessionView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    private static let script: [(Bool, String)] = [
        (true, "10時半まで30分。見出しだけやる？"),
        (false, "昨日あんまり寝られなくて。まだ手がついてない。"),
        (true, "じゃあ見出し3つだけ。本文は13時に回すね。"),
        (false, "それならできそう。あと研究室の資料も確認しないと。"),
        (true, "入れておく。就活の話が増えたね。区分を分ける？"),
        (false, "分けたい。"),
    ]

    @State private var seconds = 0
    @State private var step = 0
    @State private var lines: [Line] = []
    @State private var micOn = true
    @State private var speakerOn = false
    @State private var reviewing = false
    @State private var items: [ReviewItem] = [
        ReviewItem(symbol: "checkmark.square", title: "研究室の資料を確認する", note: "20分", newTaskMinutes: 20),
        ReviewItem(symbol: "checkmark.square", title: "スライドの見出しを3つ", note: "今日 10:00・15分"),
        ReviewItem(symbol: "arrow.left.arrow.right", title: "各スライドの執筆", note: "→ 13:00"),
        ReviewItem(symbol: "tag", title: "区分「就活」を追加", note: "", newCategory: "就活"),
        ReviewItem(symbol: "lock", title: "睡眠が短い日は15分から", note: ""),
        ReviewItem(symbol: "lock", title: "研究室の資料が気がかり", note: ""),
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
                .animation(.easeOut(duration: 0.3), value: aiTalking)
                .padding(.top, 26)
                .accessibilityHidden(true)

            Spacer(minLength: 8)

            VStack(spacing: 10) {
                ForEach(lines.suffix(3)) { line in
                    Text(line.text)
                        .font(.system(size: 15, weight: .medium))
                        .lineSpacing(4)
                        .foregroundStyle(line.fromAI ? .white : Theme.text2)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(line.fromAI ? Theme.surface : Theme.surface2, in: RoundedRectangle(cornerRadius: 18))
                        .frame(maxWidth: 300, alignment: line.fromAI ? .leading : .trailing)
                        .frame(maxWidth: .infinity, alignment: line.fromAI ? .leading : .trailing)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .padding(.bottom, 20)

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
                VStack(spacing: 8) {
                    ForEach($items) { $item in
                        Toggle(isOn: $item.on) {
                            HStack(spacing: 12) {
                                Image(systemName: item.symbol)
                                    .font(.system(size: 17, weight: .semibold))
                                    .foregroundStyle(Theme.text3)
                                    .frame(width: 22)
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
                        }
                        .tint(Theme.fill)
                        .padding(.leading, 14)
                        .padding(.trailing, 10)
                        .frame(minHeight: 60)
                        .card()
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

    private func say() {
        guard step < Self.script.count else { return }
        let (fromAI, text) = Self.script[step]
        step += 1
        withAnimation(.easeOut(duration: 0.28)) {
            lines.append(Line(fromAI: fromAI, text: text))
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
