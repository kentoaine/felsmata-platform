import SwiftUI

struct TaskAddSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var draft: TaskAddDraft
    @State private var kinds: [TaskKindDTO] = []
    @State private var isSaving = false
    @State private var saveFailed = false
    @State private var editingStart = false
    @State private var now = Date.now
    @FocusState private var titleFocused: Bool
    let onAdded: (String?) -> Void

    init(category: String?, onAdded: @escaping (String?) -> Void) {
        self.onAdded = onAdded
        var draft = TaskAddDraft()
        draft.category = category
        _draft = State(initialValue: draft)
    }

    private var spec: TaskKindDTO? { kinds.first { $0.kind == draft.fixedKind } }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    TextField("タスクの名前", text: $draft.title)
                        .font(.system(size: 17, weight: .semibold))
                        .focused($titleFocused)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 50)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    TaskFieldLimit(field: .title, text: draft.title)
                    VStack(alignment: .leading, spacing: 8) {
                        sectionTitle("区分")
                        CategoryBar(selection: draft.category) { draft.category = $0?.name }
                    }
                    startSection
                    dueSection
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
        .sheet(isPresented: $editingStart) {
            TaskStartPicker(plannedAt: draft.plannedAt) { date in
                now = .now
                draft.plannedAt = date
            }
        }
        .task {
            titleFocused = true
            kinds = await store.taskKinds() ?? []
        }
    }

    private var startSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                titleFocused = false
                editingStart = true
            } label: {
                HStack {
                    Label("始める時刻", systemImage: "clock")
                    Spacer()
                    Text(TaskMapping.startText(draft.plannedAt, now: now) ?? "未設定")
                        .foregroundStyle(draft.plannedAt == nil ? Theme.text2 : Theme.action)
                        .monospacedDigit()
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.text3)
                }
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("task-add-start")
            if let date = draft.plannedAt, date <= now {
                Text("これからの時刻を選んでください").font(.footnote).foregroundStyle(Theme.text2)
            }
        }
    }

    private var dueSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("締切")
            HStack {
                Toggle("日付を決める", isOn: $draft.hasDue)
                    .font(.system(size: 15, weight: .semibold))
                    .tint(Theme.fill)
                if draft.hasDue {
                    DatePicker("締切の日", selection: $draft.due, in: Calendar.current.startOfDay(for: .now)..., displayedComponents: .date)
                        .labelsHidden()
                }
            }
            .frame(minHeight: 44)
        }
    }

    private var kindSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionTitle("作業の種類")
            TaskKindPicker(kinds: kinds, selection: $draft.kind) { _ in draft.quantityText = "" }
            if let spec, spec.allowsQuantity { quantityRow(spec) }
        }
    }

    private func quantityRow(_ spec: TaskKindDTO) -> some View {
        HStack(spacing: 8) {
            Text("×").font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.text2).accessibilityHidden(true)
            TextField("任意", text: $draft.quantityText)
                .accessibilityLabel("量、単位は\(spec.unit)、1から\(spec.maxQuantity)まで")
                .keyboardType(.numberPad)
                .font(.system(size: 17, weight: .semibold))
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                .frame(width: 96)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                .onChange(of: draft.quantityText) { _, text in
                    let digits = TaskAddDraft.asciiDigits(text)
                    if digits != text { draft.quantityText = digits }
                }
            Text(spec.unit)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.text2)
            Spacer(minLength: 0)
            Text("1〜\(spec.maxQuantity)")
                .font(.system(size: 13, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(draft.quantityIsValid(in: spec) ? Theme.text3 : Theme.text2)
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 13, weight: .bold))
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
