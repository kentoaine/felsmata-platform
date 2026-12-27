import SwiftUI

struct HomeView: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var cheering = false
    @State private var scrollPosition = ScrollPosition()
    @State private var showsWholeDay = false
    @State private var showsIntroduction = false

    private var today: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ja_JP")
        f.dateFormat = "M月d日 E曜日"
        return f.string(from: store.sources.now())
    }

    var body: some View {
        let canRead = scenePhase == .active && !showsIntroduction && !store.showsSettings
            && store.tab == .home && store.activeCall == nil && !store.showsConfirmations
        TimelineView(.everyMinute) { _ in
            let card = store.nowCard
            ScrollView {
                VStack(spacing: 12) {
                    header
                    HomeCharacter(image: cheering ? "full_cheer" : card.character,
                                  line: cheering ? "いいね、その調子。" : HomeCopy.line(for: card, deadlineAtRisk: store.shortage != nil))
                    CallPromptNotice(canRead: canRead)
                    CallSyncFailure()
                    if store.introduction.isOpen { IntroductionNotice { showsIntroduction = true } }
                    if let prompt = store.startPrompt { StartPromptCard(prompt: prompt) }
                    #if DEBUG
                    if let reminder = store.sampleReminder {
                        SampleStartNotice(reminder: reminder)
                    } else {
                        todayAction(card)
                    }
                    #else
                    todayAction(card)
                    #endif
                    laterToday(after: card)
                    UpcomingView()
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
            .scrollPosition($scrollPosition)
            .padding(.bottom, 8)
            .onChange(of: canRead ? store.startPrompt?.target : nil, initial: true) { _, target in
                if target != nil { scrollPosition.scrollTo(edge: .top) }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: card)
            .task(id: card.changesAt) { await waitForChange(at: card.changesAt) }
        }
        .scrollIndicators(.hidden)
        .screenBackground()
        .refreshable {
            await store.load()
            if canRead { await store.introduction.catchUp() }
        }
        .task(id: canRead) {
            guard canRead else { return }
            await store.introduction.catchUp()
            if store.introduction.reopens() { showsIntroduction = true }
        }
        .sheet(isPresented: $showsIntroduction) { IntroductionSheet() }
        .onChange(of: store.cheerCount) { cheer() }
    }

    private var header: some View {
        HStack {
            Text(today)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .monospacedDigit()
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            SettingsButton()
        }
    }

    private func todayAction(_ card: NowCard) -> some View {
        TodayDecision(card: card, showsIntroduction: $showsIntroduction)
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
        Task {
            do { try await Task.sleep(for: .seconds(1.6)) } catch { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { cheering = false }
        }
    }
}

struct HomeCharacterImage: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let image: String

    var body: some View {
        Image(image)
            .resizable()
            .scaledToFit()
            .containerRelativeFrame(.vertical) { length, _ in
                typeSize.isAccessibilitySize ? 136 : min(204, max(144, length * 0.28))
            }
    }
}

private struct HomeCharacter: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let image: String
    let line: String

    var body: some View {
        VStack(spacing: 0) {
            BubbleText(text: line)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                .minimumScaleFactor(0.8)
                .multilineTextAlignment(.center)
            Button { store.tab = .call } label: {
                HomeCharacterImage(image: image)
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
    }
}

struct TodayDecision: View {
    @Environment(Store.self) private var store
    let card: NowCard
    @Binding var showsIntroduction: Bool

    var body: some View {
        let count = store.confirmations.count
        if case .clear(false) = card, count > 0 {
            PrimaryButton("確認　\(count)件", symbol: "tray.full", action: store.openConfirmations)
                .accessibilityLabel("確認、\(count)件")
                .accessibilityIdentifier("today-confirmations")
        } else if case .clear(false) = card, store.tasks.isEmpty {
            PrimaryButton("いつものAIから始める", symbol: "laptopcomputer") { showsIntroduction = true }
                .accessibilityIdentifier("home-agent-introduction")
            Button("自分で追加する", systemImage: "plus") { store.tab = .tasks }
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
        } else {
            NowCardView(card: card)
            if count > 0 {
                confirmationLink(count)
            }
        }
    }

    private func confirmationLink(_ count: Int) -> some View {
        Button(action: store.openConfirmations) {
            HStack(spacing: 10) {
                Label("確認", systemImage: "tray.full")
                Spacer(minLength: 4)
                Text("\(count)件").monospacedDigit().foregroundStyle(Theme.action)
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(Theme.text3)
            }
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .card()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("確認、\(count)件")
        .accessibilityIdentifier("today-confirmations")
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
            .padding(.top, 12)
            .padding(.bottom, 12 + SpeechBubble.tail)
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

struct TimelineRow: View {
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
