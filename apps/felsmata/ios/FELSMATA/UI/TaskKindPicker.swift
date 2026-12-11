import SwiftUI

/// 類型のチップ。10個と「おまかせ」。もう一度押すと選びを外す。
struct TaskKindPicker: View {
    let kinds: [TaskKindDTO]
    @Binding var selection: TaskAddDraft.Kind
    let choose: (TaskAddDraft.Kind) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                chip("おまかせ", isOn: selection == .auto) { toggle(.auto) }
                ForEach(kinds) { spec in
                    chip(spec.label, isOn: selection == .fixed(spec.kind)) { toggle(.fixed(spec.kind)) }
                }
            }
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

    private func chip(_ name: String, isOn: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(name)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(isOn ? .white : Theme.text2)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(isOn ? Theme.action.opacity(0.2) : .clear, in: Capsule())
                .overlay(Capsule().stroke(isOn ? Theme.action.opacity(0.9) : Theme.line))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
