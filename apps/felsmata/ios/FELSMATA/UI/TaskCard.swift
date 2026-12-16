import SwiftUI

struct TaskCard: View {
    @Environment(Store.self) private var store
    let task: TaskItem
    let isOpen: Bool
    let undo: Set<UUID>?
    @Binding var swipe: TaskSwipe
    let toggle: () -> Void
    let retain: () -> Void
    @State private var confirmsDeletion = false

    private var canSwipe: Bool { !store.redecomposing.contains(task.id) }

    private func perform(_ action: TaskSwipe.Action) {
        swipe.close()
        guard canSwipe else { return }
        switch action {
        case .completion:
            if store.complete(task.id, undo: undo) != nil { retain() }
        case .confirmDeletion:
            confirmsDeletion = true
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Button {
                if swipe.action(for: task.id) == nil { toggle() }
                swipe.close()
            } label: {
                HStack(spacing: 12) {
                    ZStack {
                        Circle().stroke(Theme.ring, lineWidth: 2.5)
                        Circle()
                            .trim(from: 0, to: CGFloat(task.doneCount) / CGFloat(max(task.subs.count, 1)))
                            .stroke(Theme.action, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                        if task.isDone {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(Theme.action)
                        } else {
                            Text("\(task.doneCount)/\(task.subs.count)")
                                .font(.system(size: 10, weight: .bold))
                                .monospacedDigit()
                                .foregroundStyle(Theme.text2)
                        }
                    }
                    .frame(width: 30, height: 30)

                    VStack(alignment: .leading, spacing: 3) {
                        Text(task.title)
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(task.isDone ? Theme.text3 : .white)
                            .strikethrough(task.isDone)
                        HStack(spacing: 10) {
                            if let due = task.dueAt {
                                let timed = ClockTime.minutes(due) != 23 * 60 + 59
                                Label(TaskMapping.dueText(due, now: .now, includingTime: timed), systemImage: "flag")
                            } else if task.isDone || task.start == nil {
                                Label(task.due, systemImage: "flag")
                            }
                            if !task.isDone, let start = task.start {
                                Label(start, systemImage: "play.fill")
                                    .foregroundStyle(Theme.action)
                                    .accessibilityLabel("\(start)に始める")
                            }
                            if !task.isDone {
                                Label("\(task.minutesLeft)分", systemImage: "clock")
                            }
                        }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                        if !task.phases.isEmpty && !task.isDone {
                            PhaseBandBar(segments: task.phaseBands)
                                .padding(.top, 3)
                        }
                        if !task.isDone, let spread = store.plan?.spread?.first(where: { $0.taskId == task.id }) {
                            SpreadStrip(spread: spread).padding(.top, 4)
                        }
                    }
                    Spacer(minLength: 0)
                    HStack(spacing: 5) {
                        Circle().fill(store.color(for: task.category)).frame(width: 7, height: 7)
                        Text(task.category)
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Theme.text2)
                    }
                    Image(systemName: "chevron.down")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .padding(.leading, 16)
                .padding([.vertical, .trailing], 14)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .modifier(TaskSwipeActions(id: task.id, isDone: task.isDone, enabled: canSwipe, swipe: $swipe, perform: perform))

            if isOpen {
                Divider().overlay(Theme.line)
                TaskDetails(task: task, beforeEditingSteps: retain)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius))
        .card()
        .contextMenu {
            if canSwipe {
                Button("削除", systemImage: "trash", role: .destructive) { perform(.confirmDeletion) }
            }
        }
        .confirmationDialog("このタスクを削除しますか？", isPresented: $confirmsDeletion, titleVisibility: .visible) {
            Button("削除", role: .destructive) {
                if canSwipe { store.delete(task.id) }
            }
            Button("キャンセル", role: .cancel) {}
        } message: {
            Text(verbatim: task.title)
        }
    }
}
