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

    private var canSwipe: Bool { !store.editingTrees.contains(task.id) }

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
                            .trim(from: 0, to: CGFloat(task.progress.fraction))
                            .stroke(Theme.action, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                        if task.isDone {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(Theme.action)
                        } else if task.progress.total > 0 {
                            Text(task.progress.label)
                                .font(.system(size: 10, weight: .bold))
                                .monospacedDigit()
                                .foregroundStyle(Theme.text2)
                        }
                    }
                    .frame(width: 40, height: 40)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(task.progress.total == 0 ? "行動なし" : task.progress.spoken)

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
                        }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                        if !task.isDone, let spread = store.plan?.spread?.first(where: { $0.taskId == task.id }),
                           spread.remainingActions != nil {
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
                .padding([.vertical, .trailing], 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .modifier(TaskSwipeActions(id: task.id, isDone: task.isDone, enabled: canSwipe, swipe: $swipe, perform: perform))

            if isOpen {
                Divider().overlay(Theme.line)
                TaskDetails(task: task, beforeEditingActions: retain)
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

struct NextActionCard: View {
    @Environment(Store.self) private var store
    let task: TaskItem
    let action: TaskNode
    let start: () -> Void

    var body: some View {
        Button(action: start) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(TaskCopy.next).font(.subheadline.bold()).foregroundStyle(Theme.action)
                    Text(action.title).font(.title3.bold()).multilineTextAlignment(.leading)
                    HStack(spacing: 8) {
                        Text(task.title).lineLimit(2)
                        Text(task.progress.label).monospacedDigit().accessibilityLabel(task.progress.spoken)
                    }
                    .font(.footnote.weight(.semibold)).foregroundStyle(Theme.text2)
                }
                Spacer(minLength: 0)
                Image(systemName: "play.fill")
                    .foregroundStyle(.white)
                    .frame(width: 48, height: 48)
                    .background(Theme.fill, in: Circle())
                    .accessibilityHidden(true)
            }
            .padding(16)
            .card()
            .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius).stroke(Theme.action, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityHint("取り組む")
        .dimmedWhenDisabled(store.editingTrees.contains(task.id))
    }
}
