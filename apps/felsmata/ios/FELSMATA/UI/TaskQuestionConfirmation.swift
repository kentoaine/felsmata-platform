import SwiftUI

struct TaskQuestionConfirmation: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let prompt: ConfirmationQueue.TaskPrompt
    @State private var sending = false
    @State private var failed = false

    private var question: TaskQuestion { prompt.question }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(prompt.title, systemImage: "checklist")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text2)
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                : AnyLayout(HStackLayout(spacing: 8))
            layout {
                Text(verbatim: question.text)
                    .font(.subheadline.bold())
                    .frame(maxWidth: .infinity, alignment: .leading)
                if sending {
                    ProgressView().frame(minWidth: 44, minHeight: 44).accessibilityLabel("送信中")
                } else {
                    Button { submit(.dismiss) } label: {
                        Text("このまま進める")
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                            .fixedSize()
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityHint("回答せずにこの質問を閉じます")
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { options }
                VStack(alignment: .leading, spacing: 4) { options }
            }
            .font(.subheadline.weight(.semibold))
            if failed {
                Text("送信を確認できません。もう一度押してください")
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
        }
        .padding(16)
        .card()
        .disabled(sending || store.editingTrees.contains(prompt.taskID))
    }

    private func submit(_ answer: TaskQuestion.Answer) {
        guard !sending else { return }
        sending = true
        failed = false
        Task {
            defer { sending = false }
            do { try await store.editTree(.answer(question.id, answer), in: prompt.taskID) }
            catch { failed = store.task(prompt.taskID)?.questions.contains(question) == true }
        }
    }

    private var options: some View {
        ForEach(question.options.indices, id: \.self) { index in
            TaskOptionChip(title: question.options[index]) { submit(.option(index)) }
                .accessibilityHint(question.text)
        }
    }
}
