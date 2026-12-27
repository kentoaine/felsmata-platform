import SwiftUI

struct TaskDayPlanView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false
    let plan: TaskDayPlan

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(plan.isPartial ? "日ごとの見込み（仮）" : "日ごとの見込み")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .accessibilityAddTraits(.isHeader)
            let preview = plan.rows.prefix(3)
            if !preview.isEmpty { assignments(preview) }
            let more = plan.rows.dropFirst(preview.count)
            if !more.isEmpty {
                DisclosureGroup(isExpanded: $expanded) {
                    assignments(more)
                } label: {
                    Text(expanded ? "折りたたむ" : "ほか\(more.count)件")
                        .font(.subheadline.weight(.medium))
                        .frame(minHeight: 44)
                }
                .tint(Theme.action)
                .transaction { transaction in
                    if reduceMotion {
                        transaction.disablesAnimations = true
                        transaction.animation = nil
                    }
                }
            }
            if let note = plan.unplaced {
                Label(note, systemImage: "tray")
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
            }
        }
        .monospacedDigit()
    }

    private func assignments(_ rows: ArraySlice<TaskDayPlan.Row>) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 8) {
            ForEach(rows.indices, id: \.self) { index in
                let row = rows[index]
                let first = index == rows.startIndex || rows[index - 1].day != row.day
                let date = Text(row.day)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                    .accessibilityHidden(true)
                GridRow(alignment: .firstTextBaseline) {
                    if !typeSize.isAccessibilitySize {
                        date.opacity(first ? 1 : 0)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        if typeSize.isAccessibilitySize && first { date }
                        Text(verbatim: row.text)
                            .font(.subheadline)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityLabel("\(row.day)、\(row.text)")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }
}
