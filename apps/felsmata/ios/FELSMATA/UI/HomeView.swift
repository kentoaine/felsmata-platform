import SwiftUI

struct HomeView: View {
    @Environment(Store.self) private var store
    @State private var popped = false
    @State private var cheering = false

    private var line: String {
        if store.failed { return "つながらない。あとでもう一度。" }
        guard let task = store.nowTask, let sub = task.nextSub else { return "今日の分は終わり。おつかれさま。" }
        if cheering { return "いいね、その調子。" }
        if store.condition?.level == "low" {
            return "\(lowReason)今日は軽めでいこう。まず\(sub.minutes)分。"
        }
        if let event = store.nextEvent, event.start.timeIntervalSinceNow < 90 * 60 {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: event.start)
            return String(format: "%d:%02dに%@。その前に1つ。", parts.hour ?? 0, parts.minute ?? 0, event.title.isEmpty ? "予定" : event.title)
        }
        return "まず\(sub.minutes)分だけやろう。"
    }

    /// 目安を下げている最初の軸を、キャラクターのひとことの前置きにする。
    private var lowReason: String {
        guard let drivers = store.condition?.drivers, drivers.direction == .down else { return "" }
        switch drivers.axes.first {
        case .sleep: return "睡眠が短めの日。"
        case .recovery: return "回復の傾向が低めの日。"
        case .schedule: return "予定が詰まった日。"
        case nil: return ""
        }
    }

    private var character: String {
        if cheering || store.nowTask == nil { return "full_cheer" }
        if store.failed { return "full_worry" }
        if let plan = store.plan, Date.now >= plan.windDownAt { return "full_sleep" }
        return store.condition?.level == "low" ? "full_think" : "full_neutral"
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

                Image(character)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 204, height: 204)
                    .scaleEffect(popped ? 1.05 : 1)
                    .offset(y: popped ? -10 : 0)
                    .background(Theme.glow.frame(width: 340, height: 340))
                    .onTapGesture(perform: talk)
                    .accessibilityLabel("通話を始める")
                    .accessibilityAddTraits(.isButton)

                NowCard()
                    .padding(.top, 4)

                VStack(spacing: 0) {
                    if let pacing = store.plan?.pacing, pacing.eased {
                        PacingStrip(pacing: pacing)
                    }
                    if let message = ConditionReason.message(for: store.plan?.reasonKey) {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.bottom, 8)
                    }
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
        .refreshable { await store.load() }
        .onChange(of: store.cheerCount) { cheer() }
    }

    private func talk() {
        pop { store.startCall() }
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
        VStack(alignment: .leading, spacing: 0) {
            if let task = store.nowTask, let sub = task.nextSub {
                HStack {
                    Label("いまやる", systemImage: "scope")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Theme.action)
                    Spacer()
                    if store.openTasks.count > 1 {
                        Button {
                            store.nowIndex += 1
                        } label: {
                            Image(systemName: "shuffle")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(Theme.text3)
                                .frame(width: 44, height: 32)
                        }
                        .accessibilityLabel("別のタスク")
                    }
                }

                Text(task.title)
                    .font(.system(size: 26, weight: .bold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                    .padding(.top, 2)

                HStack(spacing: 14) {
                    Label(task.due, systemImage: "flag")
                    if let start = task.start {
                        Label(start, systemImage: "play.fill")
                            .foregroundStyle(Theme.action)
                            .accessibilityLabel("\(start)に始める")
                    }
                    Label("\(task.minutesLeft)分", systemImage: "clock")
                    Text("\(task.doneCount)/\(task.subs.count)")
                        .accessibilityLabel("\(task.subs.count)個中\(task.doneCount)個完了")
                }
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text2)
                .monospacedDigit()
                .lineLimit(1)
                .padding(.top, 8)

                if !task.phases.isEmpty {
                    PhaseBandBar(segments: task.phaseBands)
                        .padding(.top, 8)
                }

                HStack(spacing: 10) {
                    Image(systemName: "arrow.turn.down.right")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(Theme.text3)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("次の一歩")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Theme.text3)
                        Text(sub.title)
                            .font(.system(size: 15, weight: .semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .frame(height: 52)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 12))
                .padding(.top, 14)

                Button {
                    store.startFocus(on: task.id)
                } label: {
                    Label("\(sub.minutes)分 取り組む", systemImage: "play.fill")
                        .font(.system(size: 17, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                }
                .padding(.top, 10)
            } else {
                Label("今日の分は終わり", systemImage: "checkmark")
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(Theme.action)
                    .frame(maxWidth: .infinity, minHeight: 60)
            }
        }
        .padding(16)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius))
        .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius).stroke(Theme.action.opacity(0.55), lineWidth: 1.5))
    }
}

private struct TimelineRow: View {
    let slot: Slot
    let isFirst: Bool
    let isLast: Bool

    private var accent: Color {
        if slot.state == .current { return Theme.action }
        return slot.kind == .task && slot.state == .upcoming ? Theme.text2 : Theme.text3
    }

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
                Image(systemName: slot.symbol)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(accent)
                    .padding(.vertical, 4)
                    .background(Theme.bg)
                    .accessibilityHidden(slot.kind == .task)
            }
            .frame(width: 28)
            Text(slot.name)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(slot.kind == .task && slot.state != .past ? .white : Theme.text2)
                .padding(.leading, 8)
            Spacer()
        }
        .frame(height: 46)
        .opacity(slot.state == .past && slot.kind != .task ? 0.38 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityValue(slot.agreementValue)
    }
}
