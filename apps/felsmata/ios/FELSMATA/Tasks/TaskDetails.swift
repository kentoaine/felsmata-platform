import SwiftUI

struct ActionNeeds: View {
    let actions: [TaskNode]

    private var text: String {
        var seen = Set<String>()
        return actions.flatMap { $0.needs ?? [] }
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert($0).inserted }
            .joined(separator: "・")
    }

    var body: some View {
        let needs = text
        if !needs.isEmpty {
            Text(verbatim: "要るもの：\(needs)")
                .font(.footnote)
                .foregroundStyle(Theme.text2)
                .lineLimit(1)
                .privacySensitive()
        }
    }
}

struct TaskDetails: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let task: TaskItem
    let beforeEditingActions: () -> Void

    @State private var expanded: Set<UUID>?
    @State private var editor: TaskNodeDraft?
    @State private var deleting: TaskNode?
    @State private var preparing: TaskNode?
    @State private var splitting: TaskNode?
    @State private var error: String?
    @State private var adjustment: String?

    private var tree: TaskTree { task.tree }
    private var nextID: UUID? { store.nextStep(for: task)?.id }
    private var openGoals: Set<UUID> {
        expanded ?? tree.expandedGoals(for: nextID)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let brief = task.brief, !brief.statement.isEmpty || !brief.deliverable.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    if !brief.statement.isEmpty { Text(verbatim: brief.statement).font(.subheadline) }
                    if !brief.deliverable.isEmpty {
                        Label(brief.deliverable, systemImage: "flag")
                            .font(.footnote.weight(.semibold)).foregroundStyle(Theme.text2)
                            .accessibilityLabel("できあがるもの、\(brief.deliverable)")
                    }
                }
                .padding(.vertical, 8)
                .privacySensitive()
            }
            if let schedule = store.dayPlan(for: task) {
                TaskDayPlanView(plan: schedule)
                    .padding(.vertical, 8)
                Divider().overlay(Theme.line)
            }
            CategoryBar(selection: task.category) { category in
                if let category, category.name != task.category {
                    apply(.root(TaskPatch(categoryId: category.serverID)))
                }
            }
            .padding(.vertical, 4)
            if let error {
                Text(error).font(.footnote).foregroundStyle(Theme.text2)
            }
            let next = nextID
            let suggestions = store.currentPlan(at: store.sources.now())?.decision?.breakdownSuggestions ?? []
            ForEach(tree.visibleRows(expanded: openGoals)) { row in
                HStack(alignment: .center, spacing: 0) {
                    if row.node.isAction { actionRow(row.node, isNext: row.id == next) }
                    else { goalRow(row) }
                    if !task.isDone { menu(row) }
                }
                .padding(.leading, CGFloat(row.ancestors.count) * 12)
                if row.node.isAction {
                    if !task.isDone, !row.node.done, tree.canAddAction(atParentDepth: row.ancestors.count),
                       suggestions.contains(where: { $0.taskId == task.id && $0.actionId == row.id }) {
                        Button { splitting = row.node } label: {
                            Label("分け直す", systemImage: "square.split.2x1")
                                .font(.subheadline.weight(.semibold))
                                .frame(minHeight: 44)
                        }
                        .accessibilityHint(row.node.title)
                        .padding(.leading, CGFloat(row.ancestors.count) * 12 + 32)
                    }
                    ActionNeeds(actions: [row.node])
                        .padding(.leading, CGFloat(row.ancestors.count) * 12 + 32)
                }
                if row.node.showsPreparation(taskDone: task.isDone, hasGeneral: row.id == next && task.preparation != nil) {
                    PreparationLink(node: row.node, general: row.id == next ? task.preparation : nil)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, CGFloat(row.ancestors.count) * 12 + 32)
                }
            }
            if !task.isDone {
                HStack(spacing: 8) {
                    if tree.canAddAction(atParentDepth: 0) { addAction(parent: nil) }
                    Spacer(minLength: 0)
                    if !tree.unfinishedGoals.isEmpty { emptyHeadings }
                    if store.editingTrees.contains(task.id) {
                        ProgressView()
                    }
                }
                .foregroundStyle(Theme.text2)
                pauseControl
                if task.decomposeFailed {
                    HStack {
                        Text(TaskCopy.decomposeFailed).font(.footnote)
                        Spacer(minLength: 4)
                        Button { apply(.decompose) } label: {
                            Label("再試行", systemImage: "arrow.clockwise")
                                .font(.subheadline.weight(.semibold))
                                .frame(minWidth: 44, minHeight: 44)
                        }
                    }
                    .foregroundStyle(Theme.text2)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
        .disabled(store.editingTrees.contains(task.id))
        .onChange(of: nextID) { _, next in
            if let next { expanded?.formUnion(tree.expandedGoals(for: next)) }
        }
        .sheet(item: $editor) { draft in
            TaskNodeEditor(taskID: task.id, draft: draft) { parent in
                if let parent, let updated = store.task(task.id)?.tree {
                    expanded = openGoals.union(updated.branch(through: parent))
                }
                error = nil
            }
        }
        .sheet(item: $preparing) { node in
            AgentPreparationSheet(taskID: task.id, actionID: node.id)
        }
        .sheet(item: $splitting) { node in
            TaskNodeEditor.splitting(node, in: task)
        }
        .confirmationDialog("この項目を削除しますか？", isPresented: Binding(
            get: { deleting != nil }, set: { if !$0 { deleting = nil } }
        ), titleVisibility: .visible, presenting: deleting) { node in
            Button("削除", role: .destructive) { apply(.delete(node.id)) }
            Button("キャンセル", role: .cancel) {}
        } message: { node in Text(node.title) }
    }

    @ViewBuilder private var pauseControl: some View {
        let now = store.sources.now()
        let paused = store.replies.isPaused(task, at: now)
        if task.canPauseForToday(at: now), paused || task.isPlannedToday {
            Button {
                Task { adjustment = await store.pauseForToday(task.id, paused: !paused) }
            } label: {
                Label(paused ? "今日の候補に戻す" : "今日はここまでにする",
                      systemImage: paused ? "arrow.uturn.backward" : "pause.circle")
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            }
            .accessibilityHint(paused ? "このタスクを今日の計画に戻します" : "締切を変えずに明日以降に組み直します")
            .dimmedWhenDisabled(store.replies.held != nil)
        }
        if let adjustment { Text(adjustment).font(.footnote).foregroundStyle(Theme.text2) }
    }

    private var emptyHeadings: some View {
        Menu {
            ForEach(tree.unfinishedGoals) { node in
                Menu(node.title) {
                    if let depth = tree.depth(of: node.id), tree.canAddAction(atParentDepth: depth) {
                        addAction(parent: node.id)
                    }
                    Button("削除", systemImage: "trash", role: .destructive) { deleting = node }
                }
            }
        } label: {
            Label("行動のない見出し", systemImage: "list.bullet")
                .font(.footnote)
                .frame(minHeight: 44)
        }
    }

    private func addAction(parent: UUID?) -> some View {
        Button { editor = TaskNodeDraft(mode: .add(parent: parent)) } label: {
            Label("行動を追加", systemImage: "plus")
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
        }
    }

    private func actionRow(_ node: TaskNode, isNext: Bool) -> some View {
        let remaining = TaskCopy.remaining(task.progress.total - task.progress.done)
        return Group {
            Button {
                expanded = openGoals
                beforeEditingActions()
                store.toggle(action: node.id, in: task.id)
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: node.done ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(node.done || isNext ? Theme.action : Theme.text2)
                    VStack(alignment: .leading, spacing: 4) {
                        if isNext {
                            Text("次の一歩・\(remaining)")
                                .font(.footnote.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(Theme.action)
                        }
                        Text(node.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(node.done ? Theme.text2 : .primary)
                            .strikethrough(node.done)
                        if let progress = node.progressText {
                            Text(progress).font(.footnote).foregroundStyle(Theme.text2)
                        }
                    }
                    .multilineTextAlignment(.leading)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(task.isDone && !node.done)
            .accessibilityLabel(node.title)
            .accessibilityValue([isNext ? "次の一歩、\(remaining)" : (node.done ? "完了" : "未完了"), node.progressText]
                .compactMap { $0 }.joined(separator: "、"))
            .accessibilityHint(node.done ? "未完了に戻す" : "できた")
            if !node.done && !task.isDone {
                Button {
                    expanded = openGoals
                    beforeEditingActions()
                    store.startFocus(on: task.id, nodeID: node.id)
                } label: {
                    Image(systemName: "play.fill")
                        .foregroundStyle(isNext ? Theme.action : Theme.text2)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("取り組む")
                .accessibilityHint(node.title)
            }
        }
    }

    private func goalRow(_ row: TaskTree.Row) -> some View {
        let isOpen = openGoals.contains(row.id)
        return Button {
            var updated = openGoals
            if isOpen { updated.remove(row.id) } else { updated.insert(row.id) }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { expanded = updated }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                    .font(.caption.bold()).frame(width: 16)
                VStack(alignment: .leading, spacing: 4) {
                    Text(row.node.title).font(.subheadline.bold())
                    ProgressView(value: row.progress.fraction)
                        .tint(Theme.action)
                        .accessibilityHidden(true)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Text(row.progress.label)
                    .monospacedDigit().font(.subheadline.bold())
                    .foregroundStyle(Theme.action)
                    .accessibilityLabel(row.progress.spoken)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(isOpen ? "展開中" : "折りたたみ中")
    }

    private func menu(_ row: TaskTree.Row) -> some View {
        let node = row.node
        return Menu {
            if let checkpoint = node.checkpoint, !task.isDone {
                Menu("進み具合を記録", systemImage: "circle.lefthalf.filled") {
                    CheckpointChoices(current: checkpoint) { value in
                        apply(.edit(node.id, TaskNodePatch(progressPercent: value.rawValue)))
                    }
                }
            }
            if node.canReceivePreparation {
                Button("AIに下準備を頼む", systemImage: "doc.text.magnifyingglass") { preparing = node }
            }
            Button("編集", systemImage: "pencil") { editor = .editing(node) }
            if !node.isAction && tree.canAddAction(atParentDepth: row.depth) { addAction(parent: node.id) }
            if let up = tree.destination(for: node, offset: -1) {
                Button("上へ", systemImage: "arrow.up") { apply(.edit(node.id, TaskNodePatch(position: up))) }
            }
            if let down = tree.destination(for: node, offset: 1) {
                Button("下へ", systemImage: "arrow.down") { apply(.edit(node.id, TaskNodePatch(position: down))) }
            }
            if node.isAction && tree.hasPendingAction(excluding: node.id) {
                Button("削除", systemImage: "trash", role: .destructive) { deleting = node }
            }
        } label: {
            Image(systemName: "ellipsis").foregroundStyle(Theme.text2).frame(width: 44, height: 44)
        }
        .accessibilityLabel("\(node.title)の操作")
    }

    private func apply(_ edit: TaskTreeEdit) {
        error = nil
        Task {
            do {
                try await store.editTree(edit, in: task.id)
                if case .decompose = edit { expanded = nil }
            } catch {
                self.error = TaskTreeEdit.message(for: error)
            }
        }
    }
}
