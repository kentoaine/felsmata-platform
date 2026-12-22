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
    @State private var editingTitle = false
    @State private var title = ""
    @State private var calendar: CalendarField?
    @State private var saveError: String?
    @FocusState private var titleFocused: Bool

    private var busy: Bool { store.editingTrees.contains(task.id) }
    private var canSwipe: Bool { !editingTitle && !busy }

    private enum CalendarField: String, Identifiable {
        case deadline, start
        var id: Self { self }
    }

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
            header
                .modifier(TaskSwipeActions(id: task.id, isDone: task.isDone, enabled: canSwipe, swipe: $swipe, perform: perform))
            if let saveError {
                Text(saveError)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .padding(.bottom, 8)
            }
            if isOpen {
                Divider().overlay(Theme.line)
                TaskDetails(task: task, beforeEditingActions: retain)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius))
        .card()
        .onChange(of: isOpen) { editingTitle = false }
        .sheet(item: $calendar) { field in
            switch field {
            case .start:
                TaskStartPicker(plannedAt: task.plannedAt) { date in
                    save(.start(date), failure: "始める時刻を保存できませんでした")
                }
            case .deadline:
                NavigationStack {
                    TaskCalendar(date: task.dueAt) { day in
                        if let date = TaskDeadline.date(on: day, preserving: task.dueAt) { saveDeadline(date) }
                    }
                    .padding(.horizontal, 16)
                    .navigationTitle("締切")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("閉じる") { calendar = nil } }
                        ToolbarItem(placement: .confirmationAction) { Button("締切なし") { saveDeadline(nil) } }
                    }
                }
                .presentationDetents([.height(480), .large])
            }
        }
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

    private var header: some View {
        HStack(spacing: 12) {
            if !editingTitle { progress }
            VStack(alignment: .leading, spacing: 0) {
                if editingTitle {
                    titleEditor.padding(.top, 8)
                } else if isOpen {
                    Button {
                        swipe.close()
                        saveError = nil
                        title = task.title
                        editingTitle = true
                    } label: {
                        titleLabel
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .accessibilityHint("題名を編集")
                    .disabled(busy)
                } else {
                    titleLabel
                        .padding(.top, 8)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
                timing
                if !task.isDone, let spread = store.plan?.spread?.first(where: { $0.taskId == task.id }),
                   spread.remainingActions != nil {
                    SpreadStrip(spread: spread).padding(.bottom, 8).allowsHitTesting(false)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !editingTitle {
                HStack(spacing: 8) {
                    if !task.category.isEmpty {
                        let dot = Circle().fill(store.color(for: task.category)).frame(width: 8, height: 8)
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 4) {
                                dot
                                Text(task.category).font(.caption2.bold()).foregroundStyle(Theme.text2)
                            }
                            .fixedSize()
                            dot
                        }
                    }
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.text2)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .background {
            if !editingTitle { disclosure }
        }
        .buttonStyle(.plain)
    }

    private var disclosure: some View {
        Button {
            if swipe.action(for: task.id) == nil { toggle() }
            swipe.close()
        } label: {
            Color.clear.contentShape(Rectangle())
        }
        .accessibilityLabel(isOpen ? "詳細を閉じる" : task.title)
        .accessibilityValue([task.category, task.progress.total == 0 ? "行動なし" : task.progress.spoken]
            .filter { !$0.isEmpty }.joined(separator: "、"))
        .accessibilityHint(isOpen ? "" : "詳細を開く")
        .accessibilityActions {
            if canSwipe {
                Button(task.isDone ? "未完了に戻す" : "完了にする") { perform(.completion) }
                Button("削除") { perform(.confirmDeletion) }
            }
        }
    }

    private var progress: some View {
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
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var titleLabel: some View {
        Text(task.title)
            .font(.body.bold())
            .multilineTextAlignment(.leading)
            .foregroundStyle(task.isDone ? Theme.text2 : .primary)
            .strikethrough(task.isDone)
    }

    private var titleEditor: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                TextField("題名", text: $title)
                    .font(.body.bold())
                    .focused($titleFocused)
                    .submitLabel(.done)
                    .onSubmit(saveTitle)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    .onAppear { titleFocused = true }
                Button { editingTitle = false } label: {
                    Image(systemName: "xmark").foregroundStyle(Theme.text2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("編集を取り消す")
                Button(action: saveTitle) {
                    Image(systemName: "checkmark").foregroundStyle(Theme.action)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("題名を保存")
                .dimmedWhenDisabled(TaskField.title.validated(title) == nil || busy)
            }
            TaskFieldLimit(field: .title, text: title)
        }
    }

    private var timing: some View {
        let deadline = Button {
            swipe.close()
            saveError = nil
            calendar = .deadline
        } label: {
            Label(task.due, systemImage: "flag")
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("締切、\(task.due)")
        .accessibilityHint("カレンダーで締切を変更")
        .disabled(busy)
        return Group {
            if !task.isDone {
                let planned = Button {
                    swipe.close()
                    saveError = nil
                    calendar = .start
                } label: {
                    Label(task.start ?? "始める時刻", systemImage: "clock")
                        .foregroundStyle(task.start == nil ? Theme.text2 : Theme.action)
                        .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(task.start.map { "\($0)に始める" } ?? "始める時刻を設定")
                .accessibilityHint("カレンダーで始める時刻を変更")
                .accessibilityIdentifier("task-start")
                .disabled(busy)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        deadline
                        planned
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        deadline
                        planned
                    }
                }
            } else {
                deadline
            }
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(Theme.text2)
        .monospacedDigit()
    }

    private func saveTitle() {
        guard editingTitle, !busy, let value = TaskField.title.validated(title) else { return }
        editingTitle = false
        if value != task.title { save(TaskPatch(title: value), failure: "題名を保存できませんでした") }
    }

    private func saveDeadline(_ date: Date?) {
        calendar = nil
        if date != task.dueAt { save(.deadline(date), failure: "締切を保存できませんでした") }
    }

    private func save(_ patch: TaskPatch, failure: String) {
        Task {
            do { try await store.editTree(.root(patch), in: task.id) }
            catch { saveError = failure }
        }
    }
}

struct TaskCalendar: UIViewRepresentable {
    let date: Date?
    var earliest: Date?
    let select: (Date) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UICalendarView {
        let view = UICalendarView()
        view.calendar = .current
        if let earliest { view.availableDateRange = DateInterval(start: earliest, end: .distantFuture) }
        view.tintColor = UIColor(Theme.action)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let selection = UICalendarSelectionSingleDate(delegate: context.coordinator)
        view.selectionBehavior = selection
        if let date {
            let day = view.calendar.dateComponents([.era, .year, .month, .day], from: date)
            view.visibleDateComponents = day
            selection.selectedDate = day
        }
        return view
    }

    func updateUIView(_ view: UICalendarView, context: Context) {
        context.coordinator.picker = self
    }

    final class Coordinator: NSObject, UICalendarSelectionSingleDateDelegate {
        var picker: TaskCalendar

        init(_ picker: TaskCalendar) { self.picker = picker }

        func dateSelection(_ selection: UICalendarSelectionSingleDate, didSelectDate components: DateComponents?) {
            guard let components, let day = Calendar.current.date(from: components) else { return }
            picker.select(day)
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
