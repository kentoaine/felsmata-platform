import SwiftUI

extension TaskState {
    fileprivate var symbol: String {
        switch self {
        case .notStarted: "circle"
        case .inProgress: "circle.lefthalf.filled"
        case .done: "checkmark"
        }
    }

    func accessibilityLabel(countDescription: String) -> String {
        let label = switch self {
        case .notStarted: "未着手"
        case .inProgress: "実行中"
        case .done: "完了"
        }
        return "\(label)、\(countDescription)"
    }
}

struct TaskStateChips: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let listing: TaskListing
    @Binding var selection: TaskState?

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        layout {
            ForEach(TaskState.allCases, id: \.self) { state in
                let selected = selection == state
                Button {
                    selection = selected ? nil : state
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: state.symbol)
                            .accessibilityHidden(true)
                        Text(listing.countText(for: state)).monospacedDigit()
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
                    .frame(minWidth: 44, minHeight: 30)
                    .background { if selected { Capsule().fill(Theme.surface2) } }
                    .overlay(Capsule().stroke(selected ? Theme.action : Theme.line))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(state.accessibilityLabel(countDescription: listing.countDescription(for: state)))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }
}
