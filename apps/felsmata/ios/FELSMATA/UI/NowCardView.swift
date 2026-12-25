import SwiftUI

/// 今やることの1枚。待つ・休む・終わり・失敗も同じ1枚で表す。
struct NowCardView: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let card: NowCard

    var body: some View {
        VStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 12) {
                if let piece = card.piece {
                    offer(piece)
                } else {
                    state
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
            .dimmedWhenDisabled(store.replies.held != nil)
            if store.startPrompt == nil {
                if let piece = card.piece { replies(to: piece).dimmedWhenDisabled(store.replies.held != nil) }
                if store.replies.awaitingReason != nil { reasons }
            }
            if let note = store.replies.note {
                Label(note, systemImage: "arrow.triangle.2.circlepath")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                let now = store.sources.now()
                if let id = store.replies.lastPause, let task = store.task(id),
                   store.replies.isPaused(task, at: now), store.canChangePause(for: task, at: now) {
                    Button {
                        Task { await store.pauseForToday(id, paused: false, on: Timestamp.planDay(now)) }
                    } label: {
                        Label("今日の候補に戻す", systemImage: "arrow.uturn.backward")
                            .font(.subheadline.weight(.medium))
                            .frame(minHeight: 44)
                    }
                    .accessibilityHint(task.title)
                }
            }
        }
    }

    // MARK: - 行動を出す

    @ViewBuilder private func offer(_ piece: DayDecision.Piece) -> some View {
        let task = store.task(piece.taskId)
        let node = task?.pendingAction(piece.actionId)
        let starting = if case .start = card { true } else { false }
        VStack(alignment: .leading, spacing: 4) {
            Text(starting ? task?.title ?? "" : HomeCopy.heading(for: card, now: store.sources.now()))
                .font(.footnote.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.text2)
            Text(node?.title ?? piece.title)
                .font(.title2.bold())
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Label("\(piece.minutes)分", systemImage: "timer").monospacedDigit()
                if let progress = node?.progressText {
                    Text(progress).foregroundStyle(Theme.text2)
                } else if piece.part.more { Text(HomeCopy.more).foregroundStyle(Theme.text2) }
            }
            .font(.subheadline.weight(.semibold))
            .padding(.top, 4)
        }
        .accessibilityElement(children: .combine)
        if !piece.reasons.isEmpty || task?.dueAt != nil {
            Text(HomeCopy.reason(piece, dueAt: task?.dueAt, sleep: store.capacity.sleep, now: store.sources.now()))
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let node, node.awaitingPreparation || node.preparation != nil || task?.preparation != nil {
            PreparationLink(node: node, general: task?.preparation)
                .id(node.id)
        }
        if store.startPrompt?.step != .revise && store.startPrompt?.step != .rename {
            if starting {
                PrimaryButton(HomeCopy.start, symbol: "play.fill") { store.startNow(piece) }
                    .dimmedWhenDisabled(store.editingTrees.contains(piece.taskId))
            } else {
                Button { store.startNow(piece) } label: { ReplyLabel(HomeCopy.startEarly, symbol: "play.fill") }
                    .buttonStyle(.plain)
                    .dimmedWhenDisabled(store.editingTrees.contains(piece.taskId))
            }
        }
    }

    private func replies(to piece: DayDecision.Piece) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            Button { Task { await store.declineNow(piece) } } label: { ReplyLabel(HomeCopy.notNow) }
                .accessibilityHint("今の一歩を1時間見送ります")
            Button { Task { await store.lightenNow(piece) } } label: { ReplyLabel(HomeCopy.lighter) }
            Menu {
                let now = store.sources.now()
                if let task = store.task(piece.taskId), store.canChangePause(for: task, at: now) {
                    Button {
                        Task {
                            guard store.nowCard.piece == piece else { return }
                            await store.pauseForToday(task.id, paused: true, on: Timestamp.planDay(now))
                        }
                    } label: { Label("このタスクは今日はここまで", systemImage: "pause.circle") }
                }
                Button { Task { await store.feel(.tired(at: store.sources.now())) } } label: {
                    Label("疲れたので15分休む", systemImage: "cup.and.saucer")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.headline)
                    .frame(width: 48, height: 48)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            }
            .accessibilityLabel("今日はここまで・休憩")
        }
        .buttonStyle(.plain)
    }

    private var reasons: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        return layout {
            ForEach(Reaction.Reason.allCases, id: \.self) { reason in
                Button(reason.label) { store.explainDecline(reason) }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.action)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("無理だった理由")
    }

    // MARK: - 行動が無いとき

    @ViewBuilder private var state: some View {
        if card == .loading {
            SkeletonBlock(width: 96, height: 16)
            SkeletonBlock(height: 28)
            SkeletonBlock(height: 52, radius: Theme.buttonRadius)
        } else {
            Label(HomeCopy.heading(for: card, now: store.sources.now()), systemImage: symbol)
                .font(.title2.bold())
                .monospacedDigit()
            switch card {
            case .rest(let until):
                Text("\(ClockTime.text(until))から続き").font(.subheadline).monospacedDigit().foregroundStyle(Theme.text2)
                Button { Task { await store.feel(.usual) } } label: { ReplyLabel(HomeCopy.endRest) }
                    .buttonStyle(.plain)
            case .windDown:
                if let bedtime = store.plan?.bedtimeAt {
                    Text("\(ClockTime.text(bedtime))に就寝").font(.subheadline).monospacedDigit().foregroundStyle(Theme.text2)
                }
            case .clear(let hasOpenTasks):
                PrimaryButton(hasOpenTasks ? HomeCopy.seeTasks : HomeCopy.addTask, symbol: hasOpenTasks ? "checklist" : "plus") { store.tab = .tasks }
            case .failed:
                PrimaryButton(HomeCopy.retry, symbol: "arrow.clockwise") { Task { await store.retryPlan() } }
            default: EmptyView()
            }
        }
    }

    private var symbol: String {
        switch card {
        case .rest: "cup.and.saucer"
        case .windDown: "moon"
        case .clear: "checkmark.circle"
        default: "wifi.slash"
        }
    }
}

/// 画面に1つだけ置く、塗りの主ボタン。
struct PrimaryButton: View {
    let title: String
    let symbol: String
    let action: () -> Void

    init(_ title: String, symbol: String, action: @escaping () -> Void) {
        self.title = title
        self.symbol = symbol
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.headline)
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        }
        .buttonStyle(.plain)
    }
}

/// 主ボタンの隣に並べる、塗らないボタンの見た目。
struct ReplyLabel: View {
    let title: String
    let symbol: String?

    init(_ title: String, symbol: String? = nil) {
        self.title = title
        self.symbol = symbol
    }

    var body: some View {
        HStack(spacing: 8) {
            if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
            Text(title).multilineTextAlignment(.center)
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(.white)
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity, minHeight: 48)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        .contentShape(Rectangle())
    }
}
