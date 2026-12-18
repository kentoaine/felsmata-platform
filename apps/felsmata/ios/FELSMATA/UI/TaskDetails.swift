import SwiftUI

struct TaskDetails: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let task: TaskItem
    let beforeEditingActions: () -> Void

    @State private var expanded: Set<UUID>?
    @State private var editor: TaskNodeDraft?
    @State private var deleting: TaskNode?
    @State private var error: String?

    private var tree: TaskTree { task.tree }
    private var selectedID: UUID? {
        guard let next = store.nextAction, next.task.id == task.id else { return nil }
        return next.action.id
    }
    private var openGoals: Set<UUID> {
        expanded ?? tree.expandedGoals(for: selectedID ?? tree.actions.first { !$0.done }?.id)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            CategoryBar(selection: task.category) { category in
                if let category, category.name != task.category {
                    apply(.root(TaskPatch(categoryId: category.serverID)))
                }
            }
            .padding(.vertical, 4)
            if let error {
                Text(error).font(.footnote).foregroundStyle(Theme.text2)
            }
            ForEach(tree.visibleRows(expanded: openGoals)) { row in
                HStack(alignment: .center, spacing: 0) {
                    if row.node.isAction { actionRow(row.node) }
                    else { goalRow(row) }
                    if !task.isDone { menu(row) }
                }
                .padding(.leading, CGFloat(row.ancestors.count) * 12)
            }
            if !task.isDone {
                HStack(spacing: 8) {
                    if tree.canAddAction(atParentDepth: 0) { addAction(parent: nil) }
                    Spacer(minLength: 0)
                    if !tree.unfinishedGoals.isEmpty { emptyHeadings }
                    if store.editingTrees.contains(task.id) { ProgressView() }
                }
                .foregroundStyle(Theme.text2)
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
        .sheet(item: $editor) { draft in
            TaskNodeEditor(taskID: task.id, draft: draft) { parent in
                if let parent, let updated = store.task(task.id)?.tree {
                    expanded = openGoals.union(updated.branch(through: parent))
                }
                error = nil
            }
        }
        .confirmationDialog("この項目を削除しますか？", isPresented: Binding(
            get: { deleting != nil }, set: { if !$0 { deleting = nil } }
        ), titleVisibility: .visible, presenting: deleting) { node in
            Button("削除", role: .destructive) { apply(.delete(node.id)) }
            Button("キャンセル", role: .cancel) {}
        } message: { node in Text(node.title) }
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

    private func actionRow(_ node: TaskNode) -> some View {
        Group {
            Button {
                expanded = openGoals
                beforeEditingActions()
                store.toggle(action: node.id, in: task.id)
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: node.done ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(node.done || selectedID == node.id ? Theme.action : Theme.text2)
                    Text(node.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(node.done ? Theme.text2 : .primary)
                        .strikethrough(node.done)
                        .multilineTextAlignment(.leading)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(task.isDone && !node.done)
            .accessibilityLabel(node.title)
            .accessibilityValue(node.done ? "完了" : "未完了")
            .accessibilityHint(node.done ? "未完了に戻す" : "できた")
            if !node.done && !task.isDone {
                Button {
                    expanded = openGoals
                    beforeEditingActions()
                    store.startFocus(on: task.id, nodeID: node.id)
                } label: {
                    Image(systemName: "play.fill")
                        .foregroundStyle(node.id == selectedID ? Theme.action : Theme.text2)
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
        Task {
            do {
                try await store.editTree(edit, in: task.id)
                error = nil
                if case .decompose = edit { expanded = nil }
            } catch { self.error = TaskTreeEdit.message(for: error) }
        }
    }
}
