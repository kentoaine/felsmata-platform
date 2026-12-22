import SwiftUI

/// 類型のチップ。10個と「おまかせ」。もう一度押すと選びを外す。
struct TaskKindPicker: View {
    let kinds: [TaskKindDTO]
    @Binding var selection: TaskAddDraft.Kind
    let choose: (TaskAddDraft.Kind) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                TaskOptionChip(title: "おまかせ", isOn: selection == .auto) { toggle(.auto) }
                ForEach(kinds) { spec in
                    TaskOptionChip(title: spec.label, isOn: selection == .fixed(spec.kind)) { toggle(.fixed(spec.kind)) }
                }
            }
            .font(.system(size: 14, weight: .semibold))
            .padding(.horizontal, 4)
            .padding(.vertical, 4)
        }
        .scrollIndicators(.hidden)
    }

    private func toggle(_ kind: TaskAddDraft.Kind) {
        let next = selection == kind ? TaskAddDraft.Kind.none : kind
        selection = next
        choose(next)
    }
}

struct TaskOptionChip: View {
    let title: String
    var isOn = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: title)
                .foregroundStyle(isOn ? .white : Theme.text2)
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
