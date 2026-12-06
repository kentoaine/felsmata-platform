import SwiftUI

struct HomeView: View {
    @Environment(Store.self) private var store
    @State private var popped = false
    @State private var cheering = false
    @State private var lineIndex = 0

    private var line: String {
        guard let task = store.nowTask, let sub = task.nextSub else { return "今日の分は終わり。おつかれさま。" }
        if cheering { return "いいね、その調子。" }
        let lines = ["まず\(sub.minutes)分だけやろう。", "10:30にMTG。その前に1つ。", "ゆうべは短め。軽めでいこう。"]
        return lines[lineIndex % lines.count]
    }

    private var today: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ja_JP")
        f.dateFormat = "M/d E"
        return f.string(from: .now)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ScreenHeader(title: today, isDate: true)

                BubbleText(text: line)
                    .id(line)
                    .transition(.opacity.combined(with: .scale(scale: 0.94, anchor: .bottom)))
                    .padding(.top, 6)

                Image(cheering || store.nowTask == nil ? "full_cheer" : "full_neutral")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 204, height: 204)
                    .scaleEffect(popped ? 1.05 : 1)
                    .offset(y: popped ? -10 : 0)
                    .background(Theme.glow.frame(width: 340, height: 340))
                    .onTapGesture(perform: talk)
                    .accessibilityHidden(true)

                NowCard()
                    .padding(.top, 4)

                VStack(spacing: 0) {
                    ForEach(Array(store.timeline.enumerated()), id: \.element.id) { index, slot in
                        TimelineRow(slot: slot, isFirst: index == 0, isLast: index == store.timeline.count - 1)
                    }
                }
                .padding(.top, 20)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .screenBackground()
        .onChange(of: store.cheerCount) { cheer() }
    }

    private func talk() {
        withAnimation(.easeOut(duration: 0.2)) { lineIndex += 1 }
        pop {}
    }

    private func cheer() {
        withAnimation(.easeOut(duration: 0.2)) { cheering = true }
        pop {
            withAnimation(.easeOut(duration: 0.2).delay(1.6)) { cheering = false }
        }
    }

    private func pop(then: @escaping () -> Void) {
        withAnimation(.spring(duration: 0.32)) {
            popped = true
        } completion: {
            withAnimation(.easeOut(duration: 0.2)) {
                popped = false
            } completion: {
                then()
            }
        }
    }
}

struct BubbleText: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 15, weight: .semibold))
            .padding(.horizontal, 16)
            .padding(.top, 11)
            .padding(.bottom, 11 + SpeechBubble.tail)
            .background(Theme.surface, in: SpeechBubble())
            .overlay(SpeechBubble().stroke(Theme.spectrum, lineWidth: 1.2))
    }
}

private struct SpeechBubble: Shape {
    static let tail: CGFloat = 8

    func path(in rect: CGRect) -> Path {
        let r: CGFloat = 16
        let w: CGFloat = 9
        let bottom = rect.maxY - Self.tail
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + r, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
        path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY + r), radius: r)
        path.addLine(to: CGPoint(x: rect.maxX, y: bottom - r))
        path.addArc(tangent1End: CGPoint(x: rect.maxX, y: bottom), tangent2End: CGPoint(x: rect.maxX - r, y: bottom), radius: r)
        path.addLine(to: CGPoint(x: rect.midX + w, y: bottom))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.midX - w, y: bottom))
        path.addLine(to: CGPoint(x: rect.minX + r, y: bottom))
        path.addArc(tangent1End: CGPoint(x: rect.minX, y: bottom), tangent2End: CGPoint(x: rect.minX, y: bottom - r), radius: r)
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
        path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.minX + r, y: rect.minY), radius: r)
        path.closeSubpath()
        return path
    }
}

private struct NowCard: View {
    @Environment(Store.self) private var store

    var body: some View {
        HStack(spacing: 12) {
            if let task = store.nowTask, let sub = task.nextSub {
                VStack(alignment: .leading, spacing: 4) {
                    Text(task.title)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                        .lineLimit(1)
                    Text(sub.title)
                        .font(.system(size: 19, weight: .bold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                    HStack(spacing: 12) {
                        Label("\(sub.minutes)分", systemImage: "clock")
                        Label(task.due, systemImage: "flag")
                    }
                    .labelStyle(.titleAndIcon)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .monospacedDigit()
                    .padding(.top, 4)
                }
                Spacer(minLength: 0)
                if store.openTasks.count > 1 {
                    Button {
                        store.nowIndex += 1
                    } label: {
                        Image(systemName: "shuffle")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Theme.text3)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("別のタスク")
                }
                Button {
                    store.startFocus(on: task.id)
                } label: {
                    Image(systemName: "play.fill")
                        .font(.system(size: 24))
                        .foregroundStyle(.white)
                        .frame(width: 60, height: 60)
                        .background(Theme.fill, in: Circle())
                }
                .accessibilityLabel("始める")
            } else {
                Image(systemName: "checkmark")
                    .font(.system(size: 22, weight: .bold))
                    .foregroundStyle(Theme.action)
                    .frame(maxWidth: .infinity, minHeight: 60)
                    .accessibilityLabel("今日の分は終わり")
            }
        }
        .padding(.leading, 18)
        .padding([.vertical, .trailing], 16)
        .card()
    }
}

private struct TimelineRow: View {
    let slot: Slot
    let isFirst: Bool
    let isLast: Bool

    private var accent: Color { slot.state == .current ? Theme.action : Theme.text3 }

    var body: some View {
        HStack(spacing: 0) {
            Text(slot.time)
                .font(.system(size: 13, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(slot.state == .current ? Theme.action : Theme.text2)
                .frame(width: 48, alignment: .leading)
            ZStack {
                VStack(spacing: 0) {
                    Rectangle().fill(isFirst ? .clear : Theme.line).frame(width: 1)
                    Rectangle().fill(isLast ? .clear : Theme.line).frame(width: 1)
                }
                Image(systemName: slot.kind.symbol)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(accent)
                    .padding(.vertical, 4)
                    .background(Theme.bg)
            }
            .frame(width: 28)
            Text(slot.name)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(slot.kind == .task ? .white : Theme.text2)
                .padding(.leading, 8)
            Spacer()
        }
        .frame(height: 46)
        .opacity(slot.state == .past ? 0.38 : 1)
        .accessibilityElement(children: .combine)
    }
}
