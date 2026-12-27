import SwiftUI

struct BriefConfirmation: View {
    @Environment(Store.self) private var store
    let prompt: ConfirmationQueue.BriefPrompt
    var onConfirm: () -> Void = {}
    @State private var editing = false
    @State private var draft: [String] = []
    @State private var error: String?
    @FocusState private var focus: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("理解・\(prompt.title)", systemImage: "list.bullet.clipboard")
                .font(.caption.weight(.semibold)).foregroundStyle(Theme.text2)
                .accessibilityAddTraits(.isHeader)
            if prompt.retry {
                Text(TaskCopy.decomposeFailed).font(.footnote).foregroundStyle(Theme.text2)
            }
            if let task = store.task(prompt.taskID) {
                ActionNeeds(actions: task.actions.filter { !$0.done })
            }
            if editing {
                ForEach(draft.indices, id: \.self) { index in
                    TextField("前提 \(index + 1)", text: $draft[index], axis: .vertical)
                        .focused($focus, equals: index)
                        .padding(12).background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                        .accessibilityLabel("前提 \(index + 1)")
                    if draft[index].utf16.count > 200 {
                        Text("200文字以内にしてください").font(.footnote).foregroundStyle(Theme.text2)
                    }
                }
                if let error { Text(error).font(.footnote).foregroundStyle(Theme.text2) }
                let values = draft.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                ConfirmationActions(decline: "戻る", accept: "分け直す",
                                    canAccept: prompt.brief.canRevise(with: values, retry: prompt.retry),
                                    symbol: "arrow.triangle.branch") {
                    editing = false
                    error = nil
                } onAccept: {
                    focus = nil
                    error = nil
                    Task {
                        do {
                            try await store.reviseBrief(prompt, assumptions: values)
                            onConfirm()
                        } catch { self.error = TaskTreeEdit.message(for: error) }
                    }
                }
            } else {
                Text("この前提で合ってる？").font(.headline)
                ForEach(prompt.brief.assumptions.indices, id: \.self) { index in
                    Text(verbatim: prompt.brief.assumptions[index])
                        .fixedSize(horizontal: false, vertical: true)
                }
                ConfirmationActions(decline: "直す", accept: "合ってる") {
                    draft = prompt.brief.assumptions
                    editing = true
                    focus = 0
                } onAccept: {
                    store.acceptBrief(prompt)
                    onConfirm()
                }
            }
        }
        .dimmedWhenDisabled(store.editingTrees.contains(prompt.taskID))
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}
