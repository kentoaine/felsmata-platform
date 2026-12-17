import SwiftUI

struct TaskNodeDraft: Identifiable {
    enum Mode: Equatable {
        case root
        case add(parent: UUID?)
        case edit(UUID)
    }

    let id = UUID()
    let mode: Mode
    let isAction: Bool
    var title = ""
    var criteria = ""
    var firstAction = ""

    static func root(_ task: TaskItem) -> Self {
        Self(mode: .root, isAction: false, title: task.title, criteria: task.goal)
    }

    static func editing(_ node: TaskNode) -> Self {
        Self(mode: .edit(node.id), isAction: node.isAction, title: node.title, criteria: node.doneCriteria ?? "")
    }

    static func new(parent: UUID?, isAction: Bool) -> Self {
        Self(mode: .add(parent: parent), isAction: isAction)
    }

    var needsFirstAction: Bool {
        if case .add = mode { return !isAction }
        return false
    }

    var criteriaLimit: Int { mode == .root ? GoalCriteria.rootLimit : GoalCriteria.childLimit }

    var edit: TaskTreeEdit? {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let goal = criteria.trimmingCharacters(in: .whitespacesAndNewlines)
        let first = firstAction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.utf16.count <= TaskAddDraft.titleLimit,
              isAction || mode == .root || !goal.isEmpty,
              isAction || goal.utf16.count <= criteriaLimit,
              !needsFirstAction || (!first.isEmpty && first.utf16.count <= TaskAddDraft.titleLimit) else { return nil }
        let doneCriteria = isAction ? nil : goal
        switch mode {
        case .root: return .root(title: name, goal: goal)
        case .add(let parent):
            return .add(NewTaskNode(parentId: parent, title: name, isAction: isAction, doneCriteria: doneCriteria))
        case .edit(let id):
            return .edit(id, TaskNodePatch(title: name, doneCriteria: doneCriteria))
        }
    }

    @MainActor
    mutating func save(in taskID: UUID, store: Store) async throws -> UUID? {
        guard let edit else { throw APIClient.Failure.server(status: 400, code: "invalid_input") }
        let existing = Set(store.task(taskID)?.nodes.map(\.id) ?? [])
        let result = try await store.editTree(edit, in: taskID)
        guard case .add(let input) = edit else { return nil }
        guard needsFirstAction else { return input.parentId }
        guard let goal = result.fmTaskNodes?.first(where: {
            !existing.contains($0.id) && !$0.isAction && $0.parentId == input.parentId && $0.title == input.title
        }) else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
        self = Self(mode: .add(parent: goal.id), isAction: true, title: firstAction)
        guard let action = self.edit else { throw APIClient.Failure.server(status: 400, code: "invalid_input") }
        try await store.editTree(action, in: taskID)
        return goal.id
    }
}

struct TaskNodeEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let taskID: UUID
    @State var draft: TaskNodeDraft
    let saved: (UUID?) -> Void
    @State private var saving = false
    @State private var message: String?

    private var canSave: Bool {
        guard draft.edit != nil, let task = store.task(taskID) else { return false }
        return draft.mode == .root || !task.isDone
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    field("題名", value: $draft.title, limit: TaskAddDraft.titleLimit)
                    if !draft.isAction {
                        field(draft.mode == .root ? "完了の基準（任意）" : "完了の基準", value: $draft.criteria, limit: draft.criteriaLimit)
                    }
                    if draft.needsFirstAction {
                        field("最初の行動", value: $draft.firstAction, limit: TaskAddDraft.titleLimit)
                    }
                    if let message { Text(message).font(.footnote).foregroundStyle(Theme.text2) }
                }
                .padding(20)
                .disabled(saving)
            }
            .screenBackground()
            .navigationTitle(draft.isAction ? "行動" : "ゴール")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("閉じる") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() }
                    else { Button("保存") { Task { await save() } }.disabled(!canSave) }
                }
            }
        }
        .interactiveDismissDisabled(saving)
    }

    private func field(_ name: String, value: Binding<String>, limit: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text2)
            TextField(name, text: value, axis: .vertical)
                .lineLimit(1...6)
                .onChange(of: value.wrappedValue) { _, text in value.wrappedValue = text.clipped(toUTF16: limit) }
                .padding(.horizontal, 12)
                .frame(minHeight: 48)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        }
    }

    private func save() async {
        guard !saving, canSave else { return }
        saving = true
        defer { saving = false }
        var pending = draft
        do {
            let parent = try await pending.save(in: taskID, store: store)
            saved(parent)
            dismiss()
        } catch {
            let createdGoal = draft.needsFirstAction && pending.isAction
            draft = pending
            message = (createdGoal ? "ゴールは保存しました。行動の" : "") + TaskTreeEdit.message(for: error)
        }
    }
}
