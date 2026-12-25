import SwiftUI

struct StartPromptCard: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let prompt: StartPrompt
    @State private var draft: TaskNodeDraft?

    var body: some View {
        if let task = store.task(prompt.target.taskID), let action = task.pendingAction(prompt.target.nodeID) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(action.title)
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button(action: close) {
                        Image(systemName: "xmark").frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("閉じる")
                }
                switch prompt.step {
                case .ask: reasons
                case .sending: ProgressView().accessibilityLabel("確認中")
                case .revise, .rename:
                    if let brief = ConfirmationQueue.BriefPrompt(task) {
                        BriefConfirmation(prompt: brief)
                            .id(brief.id)
                            .onChange(of: store.replies.confirmedBriefs[task.id]) { close() }
                    } else {
                        editButton(task: task, action: action)
                    }
                case .place, .redistribute:
                    choices(for: task)
                case .failed:
                    Text("次の案を受け取れませんでした。").font(.subheadline)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 16)
            .card()
            .accessibilityIdentifier("start-follow-up")
        }
    }

    private var reasons: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("何が引っかかった？").font(.headline)
            let columns = Array(repeating: GridItem(.flexible()), count: typeSize.isAccessibilitySize ? 1 : 2)
            LazyVGrid(columns: columns, spacing: 8) {
                ForEach(NotStarted.Reason.allCases, id: \.self) { reason in
                    Button {
                        Task { await store.answerStartPrompt(prompt, reason: reason) }
                    } label: {
                        Text(reason.label)
                            .font(.subheadline.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("start-reason-\(reason.rawValue)")
                }
            }
        }
    }

    private func editButton(task: TaskItem, action: TaskNode) -> some View {
        let split = prompt.step == .revise
        return Button(split ? "一歩を分ける" : "行動を言い直す") {
            draft = split ? TaskNodeDraft(mode: .add(parent: action.parentId)) : .editing(action)
        }
        .frame(minHeight: 44)
        .sheet(item: $draft) { draft in
            TaskNodeEditor(taskID: task.id, draft: draft, splitFrom: split ? action.title : nil) { _ in close() }
        }
    }

    @ViewBuilder private func choices(for task: TaskItem) -> some View {
        let place = prompt.step == .place
        let proposals = store.currentPlan(at: store.sources.now())?.decision?.choices(for: task) ?? []
        let choices = place ? proposals.filter { $0.kind == .place } : proposals
        if let outlook = store.shortage(for: task.id), !choices.isEmpty {
            AlternativeChoices(task: task, outlook: outlook, choices: choices)
        } else if place, let suggestion = store.confirmations.place, suggestion.start.taskID == task.id {
            PlaceSuggestionCard(prompt: suggestion)
        } else if place, store.canSharePlace,
                  let slot = store.timeline.first(where: { $0.target?.taskID == task.id && $0.state != .past && $0.place?.label != nil }) {
            TimelineRow(slot: slot, isFirst: true, isLast: true)
        } else {
            Text(place ? "今は別の場所の案がありません。" : "今日の配分を見直しました。")
                .font(.subheadline).foregroundStyle(Theme.text2)
        }
    }

    private func close() {
        if store.replies.startPrompt?.target == prompt.target { store.replies.startPrompt = nil }
    }
}
