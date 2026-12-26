import SwiftUI

struct TaskAddSheet: View {
    private enum Field: Hashable { case title, quantity }

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var draft: TaskAddDraft
    @State private var kinds: [TaskKindDTO] = []
    @State private var isSaving = false
    @State private var saveFailed = false
    @State private var calendar: TaskDateField?
    @State private var now = Date.now
    @FocusState private var focused: Field?
    let onAdded: (String?) -> Void

    init(category: String?, onAdded: @escaping (String?) -> Void) {
        self.onAdded = onAdded
        var draft = TaskAddDraft()
        draft.category = category
        _draft = State(initialValue: draft)
    }

    private var spec: TaskKindDTO? { draft.kind.spec(in: kinds) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    TextField("タスクの名前", text: $draft.title)
                        .font(.body.weight(.semibold))
                        .focused($focused, equals: .title)
                        .accessibilityHint("題名だけで追加できます")
                        .padding(.horizontal, 16)
                        .frame(minHeight: 50)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    TaskFieldLimit(field: .title, text: draft.title)
                    timing
                    VStack(alignment: .leading, spacing: 8) {
                        sectionTitle("区分")
                        CategoryBar(selection: draft.category) { draft.category = $0?.name }
                    }
                    if !kinds.isEmpty { kindSection }
                    if saveFailed {
                        Text("追加できませんでした。もう一度試してください")
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                    }
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .screenBackground()
            .navigationTitle("タスクを追加")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("追加") { Task { await save() } }
                        .disabled(!draft.canSave(spec: spec, now: now) || isSaving)
                }
            }
        }
        .presentationDetents([.large])
        .sheet(item: $calendar) { field in
            switch field {
            case .deadline:
                TaskDeadlinePicker(dueAt: draft.dueAt(), earliest: Calendar.current.startOfDay(for: .now)) { date in
                    now = .now
                    draft.hasDue = date != nil
                    if let date { draft.due = date }
                }
            case .start:
                TaskStartPicker(plannedAt: draft.plannedAt) { date in
                    now = .now
                    draft.plannedAt = date
                }
            }
        }
        .task {
            focused = .title
            kinds = await store.taskKinds() ?? []
        }
    }

    private var timing: some View {
        let start = TaskStartStatus(draft.plannedAt, now: now)
        let due = draft.hasDue ? TaskMapping.dueText(draft.due, now: now) : "なし"
        return VStack(alignment: .leading, spacing: 4) {
            Button {
                focused = nil
                calendar = .deadline
            } label: {
                timingRow("締切", symbol: "flag", value: due, indicator: "chevron.right")
            }
            .buttonStyle(.plain)
            .accessibilityLabel("締切")
            .accessibilityValue(due)
            .accessibilityHint("日付だけを選べます")
            .accessibilityIdentifier("task-add-deadline")
            Menu {
                Button(start == .automatic ? "おまかせ" : "おまかせに戻す",
                       systemImage: start == .automatic ? "checkmark" : "arrow.counterclockwise") {
                    draft.plannedAt = nil
                }
                Button(start == .automatic ? "開始時刻を固定" : "開始時刻を変更", systemImage: "pin") {
                    focused = nil
                    calendar = .start
                }
            } label: {
                timingRow("開始", symbol: "clock", value: start.text, indicator: "chevron.up.chevron.down")
            }
            .accessibilityLabel("開始")
            .accessibilityValue(start.text)
            .accessibilityIdentifier("task-add-start")
            if start == .automatic {
                Text("締切と進み具合に合わせて、空き時間に自動で組み込みます。")
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            } else if start == .elapsed {
                Button("おまかせに戻す") { draft.plannedAt = nil }
                    .frame(minHeight: 44)
            }
        }
    }

    private func timingRow(_ title: String, symbol: String, value: String, indicator: String) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            Label(title, systemImage: symbol)
            HStack(spacing: 8) {
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                Text(value).monospacedDigit().foregroundStyle(Theme.text2)
                Image(systemName: indicator).font(.footnote).foregroundStyle(Theme.text3).accessibilityHidden(true)
            }
        }
        .font(.subheadline.weight(.semibold))
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var kindSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionTitle("作業の種類（任意）")
            TaskKindPicker(kinds: kinds, selection: draft.kind) { kind in
                focused = nil
                draft.selectKind(kind)
            }
            if let spec, spec.allowsQuantity {
                quantityRow(spec)
                if !draft.quantityIsValid(in: spec) {
                    Text("量は1〜\(spec.maxQuantity)の範囲で入力してください")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                }
            }
        }
    }

    private func quantityRow(_ spec: TaskKindDTO) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            TextField("量（任意）", text: $draft.quantityText)
                .focused($focused, equals: .quantity)
                .accessibilityLabel("量、任意、単位は\(spec.unit)、1から\(spec.maxQuantity)まで")
                .keyboardType(.numberPad)
                .font(.body.weight(.semibold))
                .monospacedDigit()
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                .onChange(of: draft.quantityText) { _, text in
                    let digits = TaskAddDraft.asciiDigits(text)
                    if digits != text { draft.quantityText = digits }
                }
            Text("\(spec.unit)（1〜\(spec.maxQuantity)）")
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(Theme.text2)
                .accessibilityHidden(true)
                .layoutPriority(1)
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.footnote.bold())
            .foregroundStyle(Theme.text3)
            .accessibilityAddTraits(.isHeader)
    }

    private func save() async {
        now = .now
        guard !isSaving, draft.canSave(spec: spec, now: now) else { return }
        isSaving = true
        saveFailed = false
        defer { isSaving = false }
        let categoryID = store.categories.first { $0.name == draft.category }?.serverID
        do {
            try await store.addTask(draft.input(categoryID: categoryID))
            onAdded(draft.category)
            dismiss()
        } catch {
            saveFailed = true
        }
    }
}
