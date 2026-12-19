import SwiftUI

struct HomeView: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var popped = false
    @State private var cheering = false

    private var line: String {
        if store.failed { return "つながらない。あとでもう一度。" }
        if cheering { return "いいね、その調子。" }
        guard store.nextAction != nil else { return TaskCopy.noPlan }
        return TaskCopy.begin
    }

    private var character: String {
        if cheering { return "full_cheer" }
        if store.failed { return "full_worry" }
        if let plan = store.plan, Date.now >= plan.windDownAt { return "full_sleep" }
        return store.nextAction == nil ? "full_think" : "full_neutral"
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
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.94, anchor: .bottom)))
                    .padding(.top, 8)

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

                VStack(spacing: 0) {
                    if let prompt = store.placeSuggestions.current, prompt.owner == store.suggestionOwner {
                        PlaceSuggestionCard(prompt: prompt).padding(.bottom, 12)
                    }
                    if let count = store.plan?.remainingToday(in: store.tasks) {
                        PacingStrip(count: count)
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
        guard !reduceMotion else { then(); return }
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

private struct PlaceSuggestionCard: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let prompt: PlaceSuggestion

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(prompt.notice.title, systemImage: "location").font(.caption).foregroundStyle(Theme.text2)
            Text(verbatim: prompt.notice.body).font(.subheadline.weight(.semibold)).monospacedDigit()
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Button("始める", systemImage: "play.fill") { reply(.accepted) }
                    .frame(maxWidth: .infinity, minHeight: 44)
                Button("今はしない") { reply(.declined) }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .foregroundStyle(Theme.text2)
            }
            .buttonStyle(.bordered)
            .dimmedWhenDisabled(store.placeSuggestions.replying != nil)
            if store.placeSuggestions.replyFailed {
                Text("応答できませんでした").font(.caption).foregroundStyle(Theme.text2)
            }
        }
        .padding(16)
        .card()
    }

    private func reply(_ reaction: PlaceSuggestion.Reaction) {
        Task { await store.respond(to: prompt, with: reaction) }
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

private struct TimelineRow: View {
    @Environment(Store.self) private var store
    let slot: Slot
    let isFirst: Bool
    let isLast: Bool

    private var accent: Color {
        if slot.isNext { return Theme.action }
        return slot.kind == .task || slot.state == .current ? Theme.text2 : Theme.text3
    }

    var body: some View {
        if let target = slot.target, store.task(target.taskID)?.pendingAction(target.nodeID) != nil {
            Button { store.startFocus(on: target.taskID, nodeID: target.nodeID) } label: {
                row
            }
            .buttonStyle(.plain)
            .accessibilityHint("取り組む")
            .dimmedWhenDisabled(store.editingTrees.contains(target.taskID))
        } else if slot.target == nil {
            row
        }
    }

    private var row: some View {
        HStack(spacing: 8) {
            Text(slot.time)
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(accent)
                .frame(minWidth: 48, alignment: .leading)
            ZStack {
                VStack(spacing: 0) {
                    Rectangle().fill(isFirst ? .clear : Theme.line).frame(width: 1)
                    Rectangle().fill(isLast ? .clear : Theme.line).frame(width: 1)
                }
                Image(systemName: slot.symbol)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(accent)
                    .padding(.vertical, 4)
                    .background(slot.isNext ? Theme.surface : Theme.bg)
            }
            .frame(width: 20)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                if let agreed = slot.agreedTime {
                    Text(agreed == slot.time ? "決まり" : "約束 \(agreed)")
                        .font(.caption.bold()).monospacedDigit()
                        .foregroundStyle(Theme.action)
                }
                Text(slot.name)
                    .font(slot.isNext ? .headline : .subheadline.weight(.semibold))
                    .multilineTextAlignment(.leading)
                    .foregroundStyle(slot.kind == .task ? Color.primary : Theme.text2)
                if let place = slot.place, let label = place.label, store.canSharePlace {
                    HStack(spacing: 4) {
                        Label(place.name ?? label.rawValue, systemImage: label.symbol)
                        if place.suits {
                            Image(systemName: "checkmark.circle").accessibilityLabel("取り組みやすい場所")
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(Theme.text2)
                }
            }
            .padding(.vertical, 8)
            Spacer(minLength: 0)
            if slot.isNext {
                Image(systemName: "play.fill")
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(Theme.fill, in: Circle())
                    .accessibilityLabel(TaskCopy.next)
            }
        }
        .padding(.horizontal, 8)
        .frame(minHeight: slot.isNext ? 72 : 48)
        .background(slot.isNext ? Theme.surface : .clear, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius).stroke(slot.isNext ? Theme.action : .clear))
        .contentShape(Rectangle())
        .opacity(slot.state == .past && slot.kind != .task ? 0.38 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityValue(slot.agreementValue)
    }
}
