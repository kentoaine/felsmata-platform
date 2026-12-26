import SwiftUI

struct ShortageCard: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let outlook: DayDecision.Outlook

    var body: some View {
        if let task = store.task(outlook.taskId) {
            let now = store.sources.now()
            let text = HomeCopy.shortage(outlook, title: task.title, now: now)
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Label(text.title, systemImage: "flag.fill")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.text2)
                    Text(text.detail).font(.headline).monospacedDigit()
                }
                .accessibilityElement(children: .combine)
                let choices = store.currentPlan(at: now)?.decision?.choices(for: task) ?? []
                if choices.isEmpty {
                    let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
                    layout {
                        ForEach(outlook.remedies.prefix(2), id: \.self) { remedy(for: $0, task: task, now: now) }
                    }
                    .dimmedWhenDisabled(store.replies.held != nil)
                } else {
                    AlternativeChoices(task: task, outlook: outlook, choices: choices)
                        .dimmedWhenDisabled(store.replies.held != nil || store.editingTrees.contains(task.id))
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        }
    }

    @ViewBuilder private func remedy(for remedy: DayDecision.Outlook.Remedy, task: TaskItem, now: Date) -> some View {
        let label = HomeCopy.remedy(remedy)
        Group {
            switch remedy {
            case .prep:
                let actions = task.actions.filter { !$0.done }.map(\.title)
                ShareLink(item: HomeCopy.prepDraft(title: task.title, actions: actions)) { ReplyLabel(label.label, symbol: label.symbol) }
            case .ask:
                ShareLink(item: HomeCopy.askDraft(title: task.title, outlook: outlook, now: now)) { ReplyLabel(label.label, symbol: label.symbol) }
            case .move:
                Button { Task { await store.setAsideOthers(for: outlook) } } label: { ReplyLabel(label.label, symbol: label.symbol) }
            case .split:
                Button { store.tab = .tasks } label: { ReplyLabel(label.label, symbol: label.symbol) }
            }
        }
        .buttonStyle(.plain)
    }
}

/// 答えで計画が変わる質問を1つだけ出す。
struct QuestionCard: View {
    @Environment(Store.self) private var store
    let question: DayDecision.Question

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(question.text).font(.headline)
            VStack(spacing: 8) {
                ForEach(question.options) { option in
                    Button { Task { await store.answer(question, with: option) } } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(option.label).font(.subheadline.weight(.semibold))
                            Text(option.outcome).font(.caption).foregroundStyle(Theme.text2)
                        }
                        .multilineTextAlignment(.leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .dimmedWhenDisabled(store.replies.answering != nil)
            if question.contact {
                Button(HomeCopy.answerByCall, systemImage: "phone.fill") { store.talk(about: question) }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.action)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .dimmedWhenDisabled(store.replies.answering != nil)
            }
            if store.replies.answerFailed {
                Text("答えを届けられませんでした").font(.caption).foregroundStyle(Theme.text2)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}

struct PlaceSuggestionCard: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let prompt: PlaceSuggestion

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(prompt.notice.title, systemImage: "location").font(.caption).foregroundStyle(Theme.text2)
            Text(verbatim: prompt.notice.body).font(.subheadline.weight(.semibold)).monospacedDigit()
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Button("始める", systemImage: "play.fill") { reply(.accepted) }
                    .frame(maxWidth: .infinity, minHeight: 44)
                Button("今はしない") { reply(.declined) }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .foregroundStyle(Theme.text2)
            }
            .buttonStyle(.bordered)
            .dimmedWhenDisabled(store.placeSuggestions.replying != nil)
            if store.placeSuggestions.replyFailed {
                Text("応答できませんでした").font(.caption).foregroundStyle(Theme.text2)
            }
        }
        .padding(16)
        .card()
    }

    private func reply(_ reaction: PlaceSuggestion.Reaction) {
        Task { await store.respond(to: prompt, with: reaction) }
    }
}
