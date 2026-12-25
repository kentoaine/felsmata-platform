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
    @State private var calendar: TaskDateField?
    @State private var saveError: String?
    @FocusState private var titleFocused: Bool

    private var busy: Bool { store.editingTrees.contains(task.id) }
    private var canSwipe: Bool { !editingTitle && !busy }
    private var openQuestion: String? { !isOpen && !task.isDone ? task.questions.first?.text : nil }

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
                TaskDeadlinePicker(dueAt: task.dueAt) { date in
                    save(.deadline(date), failure: "締切を保存できませんでした")
                }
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
        .accessibilityValue([task.state.label, task.category, task.progress.total == 0 ? "行動なし" : task.progress.spoken]
            .filter { !$0.isEmpty }.joined(separator: "、"))
        .accessibilityHint(isOpen ? "" : openQuestion.map { "詳細で回答できます。\($0)" } ?? "詳細を開く")
        .accessibilityActions {
            if canSwipe {
                Button(task.isDone ? "未完了に戻す" : "完了にする") { perform(.completion) }
                Button("削除") { perform(.confirmDeletion) }
            }
        }
    }

    private var progress: some View {
        VStack(spacing: 4) {
            Image(systemName: task.state.symbol)
                .font(.title3.weight(.medium))
            Text(task.state.label)
                .font(.caption2.weight(.semibold))
        }
        .foregroundStyle(task.state == .notStarted ? Theme.text2 : Theme.action)
        .frame(minWidth: 40)
        .fixedSize()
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
            Label(task.dueAt == nil ? "締切なし" : "\(task.due)まで", systemImage: "flag")
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("締切、\(task.due)")
        .accessibilityHint("カレンダーで締切を変更")
        .disabled(busy)
        return Group {
            if !task.isDone {
                let start = TaskStartStatus(task.plannedAt, now: .now)
                let planned = Button {
                    swipe.close()
                    saveError = nil
                    calendar = .start
                } label: {
                    Label(start.text, systemImage: start == .automatic ? "calendar.badge.clock" : "pin")
                        .foregroundStyle(start.isUpcoming ? Theme.action : Theme.text2)
                        .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(start.accessibilityLabel)
                .accessibilityValue(start.isUpcoming ? "固定" : start.text)
                .accessibilityHint(start == .automatic ? "必要なときだけ開始時刻を固定できます" : "開始時刻の変更や固定の解除ができます")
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
