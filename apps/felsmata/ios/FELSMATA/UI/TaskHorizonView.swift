import SwiftUI

struct TaskHorizonView: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingPlan = false

    var body: some View {
        let horizon = store.taskHorizon
        VStack(spacing: 0) {
            if let goal = horizon.featured {
                Button { showingPlan = true } label: {
                    HStack(spacing: 12) {
                        GoalSummary(goal: goal)
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.bold))
                            .foregroundStyle(Theme.text2)
                    }
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(goal.previewWeeks.map(\.spokenDetail).joined(separator: "。"))
                .accessibilityHint("今週とその先の配分を開きます")
                .accessibilityIdentifier("home-task-horizon")
                .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: goal)
            }
        }
        .sheet(isPresented: $showingPlan) { HorizonSheet() }
    }
}

private struct GoalSummary: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let goal: TaskHorizon.Goal

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Label("この先", systemImage: "calendar")
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                Text(goal.deadline)
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.text2)
            Text(verbatim: goal.title)
                .font(.headline)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            allocation
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.text2)
                .contentTransition(reduceMotion ? .identity : .numericText())
        }
        .monospacedDigit()
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var allocation: some View {
        let weeks = goal.previewWeeks
        let summary = Text(goal.summary)
            .foregroundStyle(goal.state.needsAttention ? Theme.action : Theme.text2)
        if typeSize.isAccessibilitySize || weeks.isEmpty {
            summary
        } else {
            let peak = goal.peakMinutes
            ViewThatFits(in: .horizontal) {
                VStack(alignment: .leading, spacing: 4) {
                    if goal.state.needsAttention { summary }
                    HStack(alignment: .top, spacing: 16) {
                        if goal.isTentative { Text("仮案") }
                        ForEach(weeks) { week in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(week.summary)
                                WeekMarks(week: week, peakMinutes: peak)
                            }
                        }
                        if goal.weeks.count > weeks.count { Text("…") }
                    }
                }
                .fixedSize()
                summary
            }
        }
    }
}

private struct WeekMarks: View {
    let week: TaskHorizon.Week
    let peakMinutes: Double?

    var body: some View {
        let marks = week.marks(relativeTo: peakMinutes)
        HStack(alignment: .bottom, spacing: 4) {
            ForEach(marks.indices, id: \.self) { index in
                switch marks[index] {
                case .empty:
                    Capsule().fill(Theme.text3).frame(width: 6, height: 2)
                case .work:
                    Circle().strokeBorder(Theme.action, lineWidth: 1.5).frame(width: 6, height: 6)
                case .load(let fraction):
                    Capsule().fill(Theme.action).frame(width: 6, height: 6 + 10 * CGFloat(fraction))
                }
            }
        }
        .frame(height: peakMinutes == nil ? 6 : 16, alignment: .bottom)
        .accessibilityHidden(true)
    }
}

private struct HorizonSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var refreshing = false
    @State private var refreshFailed = false

    var body: some View {
        let goals = store.taskHorizon.goals
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    Text("作業の開始時刻は、空きと進み具合に合わせます。")
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                    if refreshFailed || store.planFailed || store.failed {
                        Text("最新の配分を読み込めませんでした。").font(.subheadline)
                    }
                    if goals.isEmpty {
                        ContentUnavailableView("残っているタスクはありません", systemImage: "checkmark.circle")
                    }
                    ForEach(goals) { goal in
                        NavigationLink(value: goal.id) {
                            VStack(alignment: .leading, spacing: 12) {
                                HStack(spacing: 8) {
                                    Text(verbatim: goal.title)
                                        .font(.headline)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    Image(systemName: "chevron.right")
                                        .font(.footnote.weight(.bold))
                                        .foregroundStyle(Theme.text2)
                                }
                                Text(goal.deadline + (goal.remaining > 0 ? " ・ " + TaskCopy.remaining(goal.remaining) : ""))
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(Theme.text2)
                                let peak = goal.peakMinutes
                                ForEach(goal.weeks) { week in
                                    HorizonWeek(week: week, peakMinutes: peak)
                                }
                                if goal.state != .placed {
                                    Text(goal.state.message)
                                        .font(.footnote.weight(.medium))
                                        .foregroundStyle(goal.state.needsAttention ? Theme.action : Theme.text2)
                                }
                                if let next = goal.next {
                                    Divider().overlay(Theme.line)
                                    Label(next, systemImage: "arrow.turn.down.right")
                                        .font(.subheadline)
                                        .accessibilityLabel("残っている一歩、\(next)")
                                }
                            }
                            .multilineTextAlignment(.leading)
                            .monospacedDigit()
                            .padding(16)
                            .card()
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("手順を確認して進み具合を記録できます")
                    }
                }
                .padding(20)
            }
            .screenBackground()
            .navigationTitle("今週とその先")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: UUID.self) { id in
                GoalSteps(taskID: id)
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        refreshing = true
                        Task {
                            defer { refreshing = false }
                            let now = store.sources.now()
                            store.readPlanCalendar(now: now)
                            refreshFailed = !(await store.refreshPlan(now: now, reloadingTasks: true))
                        }
                    } label: {
                        if refreshing { ProgressView() }
                        else { Image(systemName: "arrow.clockwise") }
                    }
                    .accessibilityLabel("予定を読み直して組み直す")
                    .disabled(refreshing)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("閉じる") { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .onChange(of: store.focus) { if store.focus != nil { dismiss() } }
        .onChange(of: store.tab) { if store.tab != .home { dismiss() } }
    }
}

private struct HorizonWeek: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let week: TaskHorizon.Week
    let peakMinutes: Double?

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
        layout {
            VStack(alignment: .leading, spacing: 4) {
                Text(week.label)
                    .foregroundStyle(Theme.action)
                    .font(.footnote.weight(.semibold))
                if !typeSize.isAccessibilitySize && week.days.count > 1 {
                    WeekMarks(week: week, peakMinutes: peakMinutes)
                }
            }
            Text(week.detail)
                .font(.footnote)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(week.spokenDetail)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct GoalSteps: View {
    @Environment(Store.self) private var store
    @State private var previousCount: Int?
    @State private var adjustment: String?
    let taskID: UUID

    var body: some View {
        ScrollView {
            if let task = store.task(taskID) {
                let now = store.sources.now()
                let paused = store.replies.isPaused(task, at: now)
                VStack(alignment: .leading, spacing: 16) {
                    Text(verbatim: task.title).font(.title2.bold())
                    if let outlook = store.shortage(for: taskID) {
                        ShortageCard(outlook: outlook)
                    }
                    if task.isDone {
                        Label("完了しました", systemImage: "checkmark.circle").foregroundStyle(Theme.action)
                    } else if let previousCount, task.doneCount != previousCount {
                        Text(task.progress.spoken).font(.subheadline).foregroundStyle(Theme.action)
                    }
                    TaskDetails(task: task) { previousCount = task.doneCount }
                        .padding(.vertical, 8)
                        .card()
                    if task.canPauseForToday(at: now), paused || task.isPlannedToday {
                        Button {
                            Task { adjustment = await store.pauseForToday(task.id, paused: !paused) }
                        } label: {
                            Label(paused ? "今日も候補に戻す" : "今日はここまでにする",
                                  systemImage: paused ? "arrow.uturn.backward" : "pause.circle")
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                        .dimmedWhenDisabled(store.replies.held != nil || store.editingTrees.contains(task.id))
                        Text(paused ? "今日はこのタスクを外しました。締切はそのままです。" : "残りを明日以降に組み直します。締切は変わりません。")
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                    }
                    if let adjustment, !task.isDone {
                        Text(adjustment).font(.subheadline)
                    }
                }
                .padding(20)
            } else {
                ContentUnavailableView("このタスクはありません", systemImage: "checklist")
            }
        }
        .screenBackground()
        .navigationTitle("進み具合")
        .navigationBarTitleDisplayMode(.inline)
    }
}
