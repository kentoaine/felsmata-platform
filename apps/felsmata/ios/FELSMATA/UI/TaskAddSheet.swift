import SwiftUI

/// プラスボタンから開く追加シート。類型の表が読めないときは、題名・区分・締切だけで追加する。
struct TaskAddSheet: View {
    private struct EstimateKey: Equatable {
        var kind: String?
        var quantity: Int?
        var isValid: Bool
    }

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var draft: TaskAddDraft
    @State private var kinds: [TaskKindDTO] = []
    @State private var estimate: TaskEstimateDTO?
    @State private var isAddingCategory = false
    @State private var newCategory = ""
    @State private var isSaving = false
    @State private var saveFailed = false
    @State private var isCreatingCategory = false
    @State private var categoryFailed = false
    @FocusState private var titleFocused: Bool
    @FocusState private var categoryFocused: Bool
    let onAdded: (String?) -> Void

    init(category: String?, onAdded: @escaping (String?) -> Void) {
        self.onAdded = onAdded
        var draft = TaskAddDraft()
        draft.category = category
        _draft = State(initialValue: draft)
    }

    private var spec: TaskKindDTO? { kinds.first { $0.kind == draft.fixedKind } }

    private var estimateKey: EstimateKey {
        EstimateKey(kind: draft.fixedKind, quantity: draft.quantity, isValid: draft.quantityIsValid(in: spec))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    TextField("タスクの名前", text: $draft.title)
                        .font(.system(size: 17, weight: .semibold))
                        .focused($titleFocused)
                        .onChange(of: draft.title) { _, text in
                            let clipped = text.clipped(toUTF16: TaskAddDraft.titleLimit)
                            if clipped != text { draft.title = clipped }
                        }
                        .padding(.horizontal, 16)
                        .frame(minHeight: 50)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    categorySection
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
                        .disabled(!draft.canSave(spec: spec) || isSaving)
                }
            }
        }
        .presentationDetents([.large])
        .task {
            titleFocused = true
            kinds = await store.taskKinds() ?? []
        }
        .task(id: estimateKey) { await refreshEstimate() }
        .onChange(of: draft.fixedKind) { estimate = nil }
    }

    private var categorySection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("区分")
            HStack(spacing: 4) {
                CategoryBar(selection: draft.category) { draft.category = $0 }
                Button {
                    isAddingCategory.toggle()
                    categoryFailed = false
                    categoryFocused = isAddingCategory
                } label: {
                    Image(systemName: isAddingCategory ? "xmark" : "plus")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel(isAddingCategory ? "区分の追加をやめる" : "区分を追加")
            }
            if isAddingCategory {
                HStack(spacing: 8) {
                    TextField("区分の名前", text: $newCategory)
                        .submitLabel(.done)
                        .focused($categoryFocused)
                        .onChange(of: newCategory) { _, text in
                            let clipped = text.clipped(toUTF16: Self.categoryNameLimit)
                            if clipped != text { newCategory = clipped }
                        }
                        .onSubmit { Task { await addCategory() } }
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    Button("作る") { Task { await addCategory() } }
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .frame(minWidth: 44, minHeight: 44)
                        .disabled(newCategory.trimmingCharacters(in: .whitespaces).isEmpty || isCreatingCategory)
                }
                if categoryFailed {
                    Text("区分を作れませんでした。もう一度試してください")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                }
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
            TaskKindPicker(kinds: kinds, selection: $draft.kind) { kind in
                if case .fixed(let key) = kind, let chosen = kinds.first(where: { $0.kind == key }) {
                    draft.quantityText = String(chosen.defaultQuantity)
                } else {
                    draft.quantityText = ""
                }
            }
            if let spec {
                quantityRow(spec)
                estimateRow
            }
        }
    }

    private func quantityRow(_ spec: TaskKindDTO) -> some View {
        HStack(spacing: 8) {
            Text("×").font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.text2).accessibilityHidden(true)
            TextField(String(spec.defaultQuantity), text: $draft.quantityText)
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

    @ViewBuilder
    private var estimateRow: some View {
        if let estimate {
            VStack(alignment: .leading, spacing: 8) {
                Text(estimate.text)
                    .font(.system(size: 28, weight: .bold))
                    .monospacedDigit()
                PhaseBandBar(segments: estimate.phases.map {
                    PhaseBandSegment(id: UUID(), name: $0.name, minutes: $0.minutes, doneMinutes: 0, skipped: $0.skipped)
                }, height: 8)
                Text(estimate.phases.filter { !$0.skipped }.map(\.name).joined(separator: " / "))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text3)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private static let categoryNameLimit = 24

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(Theme.text3)
            .accessibilityAddTraits(.isHeader)
    }

    /// 入力が止まってから呼ぶ。量が範囲外のときは古い見込みを残さない。
    private func refreshEstimate() async {
        guard let kind = estimateKey.kind, estimateKey.isValid else {
            estimate = nil
            return
        }
        do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
        let result = await store.estimate(kind: kind, quantity: estimateKey.quantity)
        guard !Task.isCancelled else { return }
        estimate = result
    }

    private func addCategory() async {
        let name = newCategory.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, !isCreatingCategory else { return }
        isCreatingCategory = true
        defer { isCreatingCategory = false }
        do {
            draft.category = try await store.createCategory(name)
            newCategory = ""
            isAddingCategory = false
            categoryFailed = false
        } catch {
            categoryFailed = true
        }
    }

    private func save() async {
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
