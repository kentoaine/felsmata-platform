import SwiftUI

struct TaskNodeDraft: Identifiable {
    enum Mode {
        case add(parent: UUID?)
        case edit(TaskNode)
    }

    let id = UUID()
    let mode: Mode
    var title = ""

    static func editing(_ node: TaskNode) -> Self {
        Self(mode: .edit(node), title: node.title)
    }

    var heading: String {
        if case .edit(let node) = mode, !node.isAction { return "見出し" }
        return "行動"
    }

    var edit: TaskTreeEdit? {
        guard let name = TaskField.title.validated(title) else { return nil }
        switch mode {
        case .add(let parent): return .add(NewTaskNode(parentId: parent, title: name))
        case .edit(let node): return .edit(node.id, TaskNodePatch(title: name))
        }
    }
}

struct TaskNodeEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let taskID: UUID
    @State var draft: TaskNodeDraft
    var splitFrom: String?
    let saved: (UUID?) -> Void
    @State private var saving = false
    @State private var message: String?
    @FocusState private var focused: Bool

    static func splitting(_ node: TaskNode, in task: TaskItem) -> Self {
        Self(taskID: task.id, draft: TaskNodeDraft(mode: .add(parent: node.parentId)), splitFrom: node.title) { _ in }
    }

    private var canSave: Bool { draft.edit != nil && store.task(taskID)?.isDone == false }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if let splitFrom {
                        Text("「\(splitFrom)」から分けて追加する一歩")
                            .font(.subheadline).foregroundStyle(Theme.text2)
                    }
                    TextField("題名", text: $draft.title, axis: .vertical)
                        .lineLimit(1...6)
                        .focused($focused)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 48)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    TaskFieldLimit(field: .title, text: draft.title)
                    if let message { Text(message).font(.footnote).foregroundStyle(Theme.text2) }
                }
                .padding(20)
                .disabled(saving)
            }
            .screenBackground()
            .navigationTitle(draft.heading)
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
        .onAppear { focused = true }
    }

    private func save() async {
        guard !saving, canSave, let edit = draft.edit else { return }
        saving = true
        defer { saving = false }
        do {
            try await store.editTree(edit, in: taskID)
            if case .add(let node) = edit { saved(node.parentId) } else { saved(nil) }
            dismiss()
        } catch {
            message = TaskTreeEdit.message(for: error)
        }
    }
}
