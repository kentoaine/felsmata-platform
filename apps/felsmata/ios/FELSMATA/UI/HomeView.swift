import SwiftUI

struct HomeView: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var popped = false
    @State private var cheering = false
    @State private var showsWholeDay = false
    @State private var showsIntroduction = false

    private var today: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ja_JP")
        f.dateFormat = "M月d日 E曜日"
        return f.string(from: store.sources.now())
    }

    var body: some View {
        // 待つ・休むの残りは時計だけで進むので、1分ごとに読み直す。
        TimelineView(.everyMinute) { _ in
            let card = store.nowCard
            let question = store.question
            // 通知から開いた質問は、探さずに答えられるよう一番上に置く。
            let opened = question.map { $0.id == store.openedQuestion } ?? false
            ScrollView {
                VStack(spacing: 0) {
                    header
                    character(for: card)
                    VStack(spacing: 12) {
                        if opened, let question { QuestionCard(question: question) }
                        NowCardView(card: card)
                        if case .clear(false) = card, store.tasks.isEmpty, store.inbox.isEmpty {
                            Button { showsIntroduction = true } label: {
                                Label("いつものAIから始める", systemImage: "laptopcomputer")
                                    .font(.subheadline.weight(.semibold))
                                    .frame(minHeight: 44)
                            }
                            .accessibilityIdentifier("home-agent-introduction")
                        }
                        TaskHorizonView()
                        if !opened, let question { QuestionCard(question: question) }
                        if question == nil, let prompt = store.placeSuggestions.current, prompt.owner == store.suggestionOwner,
                           store.maySuggest(prompt.start, at: store.sources.now()),
                           prompt.start.taskID != card.piece?.taskId || prompt.start.nodeID != card.piece?.actionId {
                            PlaceSuggestionCard(prompt: prompt)
                        }
                    }
                    laterToday(after: card)
                        .padding(.top, 24)
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: card)
            .task(id: card.changesAt) { await waitForChange(at: card.changesAt) }
            .id(store.openedQuestion)
        }
        .scrollIndicators(.hidden)
        .screenBackground()
        .refreshable { await store.load() }
        .sheet(isPresented: $showsIntroduction) { AgentIntroductionSheet() }
        .onChange(of: store.cheerCount) { cheer() }
    }

    private var header: some View {
        HStack {
            Text(today)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .monospacedDigit()
            Spacer(minLength: 0)
            SettingsButton()
        }
    }

    private func character(for card: NowCard) -> some View {
        let line = cheering ? "いいね、その調子。" : HomeCopy.line(for: card, deadlineAtRisk: store.shortage != nil)
        return VStack(spacing: 0) {
            BubbleText(text: line)
                .id(line)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.94, anchor: .bottom)))
            Button { store.tab = .call } label: {
                Image(cheering ? "full_cheer" : card.character)
                    .resizable()
                    .scaledToFit()
                    .containerRelativeFrame(.vertical) { length, _ in
                        typeSize.isAccessibilitySize ? 136 : min(204, max(144, length * 0.28))
                    }
                    .scaleEffect(popped ? 1.05 : 1)
                    .offset(y: popped ? -8 : 0)
                    .background(Theme.glow.frame(width: 340, height: 340).allowsHitTesting(false))
                    .overlay(alignment: .bottomTrailing) {
                        Image(systemName: "waveform")
                            .font(.headline)
                            .foregroundStyle(Theme.action)
                            .frame(width: 44, height: 44)
                            .background(Theme.surface, in: Circle())
                    }
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("通話画面を開く")
            .accessibilityHint("次の画面で通話を始められます")
            .accessibilityIdentifier("home-open-call")
        }
        .padding(.vertical, 8)
    }

    @ViewBuilder private func laterToday(after card: NowCard) -> some View {
        let slots = store.laterToday(after: card)
        if !slots.isEmpty {
            let visible = showsWholeDay ? slots : Array(slots.prefix(2))
            VStack(spacing: 0) {
                Button { showsWholeDay.toggle() } label: {
                    HStack(spacing: 8) {
                        Text(HomeCopy.later).font(.subheadline.weight(.semibold))
                        Spacer()
                        if slots.count > 2 {
                            Image(systemName: showsWholeDay ? "chevron.up" : "chevron.down").font(.footnote.weight(.semibold))
                        }
                    }
                    .foregroundStyle(Theme.text2)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .allowsHitTesting(slots.count > 2)
                .accessibilityValue(slots.count > 2 ? (showsWholeDay ? "全部を表示中" : "次の2つを表示中") : "")
                ForEach(Array(visible.enumerated()), id: \.element.id) { index, slot in
                    TimelineRow(slot: slot, isFirst: index == 0, isLast: index == visible.count - 1)
                }
            }
        }
    }

    private func waitForChange(at date: Date?) async {
        guard let date else { return }
        do { try await Task.sleep(for: .seconds(max(1, date.timeIntervalSince(store.sources.now())))) } catch { return }
        await store.refreshPlan()
    }

    private func cheer() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { cheering = true }
        pop()
        Task {
            do { try await Task.sleep(for: .seconds(1.6)) } catch { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { cheering = false }
        }
    }

    private func pop() {
        guard !reduceMotion else { return }
        withAnimation(.spring(duration: 0.32)) {
            popped = true
        } completion: {
            withAnimation(.easeOut(duration: 0.2)) { popped = false }
        }
    }
}

private extension NowCard {
    var character: String {
        switch self {
        case .start: "full_neutral"
        case .wait, .loading: "full_think"
        case .rest, .windDown: "full_sleep"
        case .clear(let hasOpenTasks): hasOpenTasks ? "full_cheer" : "full_think"
        case .failed: "full_worry"
        }
    }
}

struct BubbleText: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.subheadline.weight(.semibold))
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
    @ScaledMetric(relativeTo: .subheadline) private var symbolWidth = 20
    let slot: Slot
    let isFirst: Bool
    let isLast: Bool

    private var accent: Color {
        slot.kind == .task || slot.state == .current ? Theme.text2 : Theme.text3
    }

    var body: some View {
        if let target = slot.target {
            Button { store.startFocus(on: target.taskID, nodeID: target.nodeID) } label: {
                row
            }
            .buttonStyle(.plain)
            .accessibilityHint("取り組む")
            .dimmedWhenDisabled(store.editingTrees.contains(target.taskID))
        } else {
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
                    .background(Theme.bg)
            }
            .frame(width: symbolWidth)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                if let agreed = slot.agreedTime {
                    Text(agreed == slot.time ? "決まり" : "約束 \(agreed)")
                        .font(.caption.bold()).monospacedDigit()
                        .foregroundStyle(Theme.action)
                }
                Text(slot.name)
                    .font(.subheadline.weight(.semibold))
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
        }
        .padding(.horizontal, 8)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(slot.agreementValue)
    }
}
