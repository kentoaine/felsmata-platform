import SwiftUI

struct AlternativeChoices: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let task: TaskItem
    let outlook: DayDecision.Outlook
    let choices: [DayDecision.Alternative]
    @State private var preparing: TaskNode?
    @State private var splitting: TaskNode?
    @State private var removal: Removal?
    @State private var error: String?

    private struct Removal {
        let choice: DayDecision.Alternative
        let actions: [TaskNode]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                if let title = choice.title(for: task) {
                    if let draft = choice.consultation(title: task.title) {
                        ShareLink(item: draft) { row(choice, title: title) }
                            .accessibilityHint("相談の下書きを開きます")
                    } else {
                        Button { apply(choice) } label: { row(choice, title: title) }
                            .accessibilityHint(choice.kind == .earlier || choice.kind == .place ? "集中タイマーを始めます" : "")
                    }
                }
            }
            if let error { Text(error).foregroundStyle(Theme.text2).font(.footnote) }
        }
        .buttonStyle(.plain)
        .sheet(item: $preparing) { node in
            AgentPreparationSheet(taskID: task.id, actionID: node.id)
        }
        .sheet(item: $splitting) { node in
            TaskNodeEditor(taskID: task.id, draft: TaskNodeDraft(mode: .add(parent: node.parentId)),
                           splitFrom: node.title) { _ in }
        }
        .confirmationDialog("次の行動を削除しますか？", isPresented: Binding(
            get: { removal != nil }, set: { if !$0 { removal = nil } }
        ), titleVisibility: .visible, presenting: removal) { request in
            Button("削除", role: .destructive) {
                Task {
                    do { try await store.removeOptionalActions(request.choice, confirmed: request.actions) }
                    catch { self.error = TaskTreeEdit.message(for: error) }
                }
            }
            Button("キャンセル", role: .cancel) {}
        } message: { request in
            Text(verbatim: request.actions.map(\.title).joined(separator: "\n"))
        }
    }

    private func row(_ choice: DayDecision.Alternative, title: String) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            Label(title, systemImage: choice.symbol)
                .font(.subheadline.weight(.semibold))
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(choice.outcome)
                .font(.caption.weight(.semibold))
                .foregroundStyle(choice.resolves ? Theme.action : Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
                .layoutPriority(1)
        }
        .monospacedDigit()
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        .accessibilityElement(children: .combine)
    }

    private func apply(_ choice: DayDecision.Alternative) {
        guard store.shortage(for: task.id) == outlook else { return }
        error = nil
        switch choice.kind {
        case .earlier, .place: store.startAlternative(choice)
        case .move: Task { await store.moveAlternative(choice) }
        case .prep:
            preparing = task.actions.first { $0.canReceivePreparation && $0.aiAssist == "prep" }
                ?? task.actions.first(where: \.canReceivePreparation)
            if preparing == nil { store.tab = .tasks }
        case .split:
            splitting = task.actions.first { !$0.done && $0.splittable == false } ?? store.nextStep(for: task)
            if splitting == nil { store.tab = .tasks }
        case .scope:
            if let actions = choice.removable(in: task) { removal = Removal(choice: choice, actions: actions) }
        case .deadline, .team: break
        }
    }
}
