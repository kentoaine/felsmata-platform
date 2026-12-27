import SwiftUI

extension TaskState {
    var symbol: String {
        switch self {
        case .notStarted: "circle"
        case .inProgress: "circle.lefthalf.filled"
        case .done: "checkmark.circle.fill"
        }
    }

    var label: String {
        switch self {
        case .notStarted: "未着手"
        case .inProgress: "実施中"
        case .done: "完了"
        }
    }

    func accessibilityLabel(countDescription: String) -> String {
        "\(label)、\(countDescription)"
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
                    selection = selection == state ? nil : state
                } label: {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 4) {
                            Image(systemName: state.symbol).accessibilityHidden(true)
                            Text(state.label)
                            Text(listing.countText(for: state)).monospacedDigit()
                        }
                        HStack(spacing: 4) {
                            Text(state.label)
                            Text(listing.countText(for: state)).monospacedDigit()
                        }
                        VStack(spacing: 2) {
                            Text(state.label)
                            Text(listing.countText(for: state)).monospacedDigit()
                        }
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(selected ? Theme.action : Theme.text2)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 8)
                    .frame(minWidth: 44, maxWidth: .infinity, minHeight: 36)
                    .background { if selected { Capsule().fill(Theme.surface2) } }
                    .overlay(Capsule().stroke(selected ? Theme.action : Theme.line))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(state.accessibilityLabel(countDescription: listing.countDescription(for: state)))
                .accessibilityHint(selected ? "もう一度押すと絞り込みを解除します" : "")
                .accessibilityRemoveTraits(selected ? [] : .isSelected)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }
}
