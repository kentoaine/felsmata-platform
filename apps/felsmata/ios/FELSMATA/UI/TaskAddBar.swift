import SwiftUI

struct TaskAddBar: View {
    @Environment(Store.self) private var store
    @State private var draft = QuickTaskDraft()
    @State private var saving = false
    @State private var failed = false
    let category: String?
    let added: (UUID) -> Void
    let openSheet: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let suggestion = draft.suggestion {
                chip(suggestion).disabled(saving)
                if suggestion.starts {
                    let reminder = suggestion.date.addingTimeInterval(5 * 60)
                    Label("始めていなければ\(TaskMapping.dueText(reminder, now: .now, includingTime: true))ごろに電話が来ることがあります",
                          systemImage: "phone")
                        .font(.caption)
                        .foregroundStyle(Theme.text2)
                }
            }
            if draft.title.utf16.count > TaskAddDraft.titleLimit {
                Text("\(draft.title.utf16.count) / \(TaskAddDraft.titleLimit)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Theme.text2)
                    .accessibilityLabel("題名は\(TaskAddDraft.titleLimit)文字以内にしてください")
            } else if failed {
                Button("追加できませんでした。再試行", action: submit)
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            }
            entry
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .background(Theme.bg)
    }

    private func chip(_ suggestion: QuickTaskDraft.Suggestion) -> some View {
        let date = TaskMapping.dueText(suggestion.date, now: .now, includingTime: suggestion.timed)
        let timing = date + (suggestion.starts ? "から" : "まで")
        return Button {
            draft.removeSuggestion()
            failed = false
        } label: {
            HStack(spacing: 8) {
                let when = Label(timing, systemImage: suggestion.starts ? "play.fill" : "flag.fill")
                    .foregroundStyle(Theme.action)
                    .monospacedDigit()
                let title = Text(suggestion.title).lineLimit(1)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        when
                        title
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        when
                        title
                    }
                }
                Image(systemName: "xmark")
                    .layoutPriority(1)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(Theme.text2)
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.cardRadius))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(suggestion.title)、\(timing)、日時を外す")
        .accessibilityHint("入力した文をそのまま題名にします")
    }

    private var entry: some View {
        HStack(spacing: 4) {
            Button(action: openSheet) {
                Image(systemName: "plus")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("詳しく追加")
            TextField("タスクを追加", text: Binding(get: { draft.text }, set: {
                draft.edit($0)
                failed = false
            }))
                .font(.subheadline)
                .disabled(saving)
                .submitLabel(.done)
                .onSubmit(submit)
            if saving { ProgressView().accessibilityLabel("追加中") }
            Button {
                store.startCall()
            } label: {
                Image(systemName: "mic.fill")
                    .font(.system(size: 16))
                    .foregroundStyle(.white)
                    .frame(width: 38, height: 38)
                    .background(Theme.fill, in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("話して登録")
        }
        .padding(.leading, 4)
        .padding(.trailing, 6)
        .frame(minHeight: 50)
        .background(Theme.surface2, in: Capsule())
        .overlay(Capsule().stroke(Theme.line))
    }

    private func submit() {
        let categoryID = store.categories.first { $0.name == category }?.serverID
        guard !saving, let input = draft.input(categoryID: categoryID) else { return }
        saving = true
        failed = false
        Task {
            defer { saving = false }
            do {
                try await store.addTask(input, onAdded: added)
                draft = QuickTaskDraft()
            } catch {
                failed = true
            }
        }
    }
}
