import SwiftUI

struct TaskKindPicker: View {
    let kinds: [TaskKindDTO]
    let selection: TaskAddDraft.Kind
    let choose: (TaskAddDraft.Kind) -> Void

    var body: some View {
        let selected = selection.spec(in: kinds)
        VStack(alignment: .leading, spacing: 8) {
            choices(selected).font(.subheadline.weight(.semibold))
            if let preview = selected?.phasePreview {
                Text("工程の例　\(preview)")
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel("工程の例、\(preview)")
            }
        }
    }

    private func choices(_ selected: TaskKindDTO?) -> some View {
        Menu {
            Button { choose(.none) } label: {
                if selected == nil {
                    Label("おまかせ", systemImage: "checkmark")
                } else {
                    Text("おまかせ")
                }
            }
            .accessibilityAddTraits(selected == nil ? .isSelected : [])
            Divider()
            ForEach(TaskKindSection.grouped(kinds)) { section in
                Menu(section.title) {
                    ForEach(section.kinds) { spec in
                        Button { choose(.fixed(spec.kind)) } label: {
                            if selected?.kind == spec.kind {
                                Label(spec.label, systemImage: "checkmark")
                            } else {
                                Text(verbatim: spec.label)
                            }
                        }
                        .accessibilityAddTraits(selected?.kind == spec.kind ? .isSelected : [])
                    }
                }
            }
        } label: {
            HStack(spacing: 8) {
                Text(selected?.label ?? "おまかせ")
                    .lineLimit(nil)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.footnote)
                    .accessibilityHidden(true)
            }
            .foregroundStyle(selected == nil ? Theme.text2 : Theme.action)
            .padding(.horizontal, 12)
            .frame(minWidth: 44, minHeight: 44)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            .contentShape(Rectangle())
        }
        .menuOrder(.fixed)
        .accessibilityLabel("作業の種類")
        .accessibilityValue(selected?.label ?? "おまかせ")
        .accessibilityHint("題名から選ぶか、自分で種類を指定できます")
        .accessibilityIdentifier("task-add-kind")
    }
}

struct TaskOptionChip: View {
    let title: String
    var isOn = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if isOn { Image(systemName: "checkmark").accessibilityHidden(true) }
                Text(verbatim: title)
            }
            .foregroundStyle(isOn ? Theme.action : Theme.text2)
            .padding(.horizontal, 12)
            .frame(minWidth: 44, minHeight: 44)
            .background(isOn ? Theme.action.opacity(0.2) : .clear, in: Capsule())
            .overlay(Capsule().stroke(isOn ? Theme.action.opacity(0.9) : Theme.line))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
