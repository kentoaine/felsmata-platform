import SwiftUI

struct UpcomingView: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var expanded = false

    var body: some View {
        let all = store.upcomingDays
        let preview = UpcomingDay.preview(all)
        let days = expanded ? all : preview
        let hidden = all.reduce(0) { $0 + $1.entries.count } - preview.reduce(0) { $0 + $1.entries.count }
        let shortage = store.shortage.flatMap { risk in
            let task = store.task(risk.taskId)
            let choices = task.flatMap { store.plan?.decision?.choices(for: $0) } ?? []
            return choices.isEmpty && store.question?.taskId == risk.taskId && store.question?.topic == .shortage ? nil : risk
        }
        if !days.isEmpty || shortage != nil {
            VStack(alignment: .leading, spacing: 12) {
                Text("これから")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                    .accessibilityAddTraits(.isHeader)
                if let shortage { ShortageCard(outlook: shortage) }
                ForEach(days) { day in
                    dayRow(day)
                    if day.id != days.last?.id { Divider().overlay(Theme.line) }
                }
                if hidden > 0 {
                    Button { expanded.toggle() } label: {
                        Label(expanded ? "折りたたむ" : "あと\(hidden)件を見る", systemImage: expanded ? "chevron.up" : "chevron.down")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(Theme.action)
                }
            }
            .padding(.top, 12)
        }
    }

    private func dayRow(_ day: UpcomingDay) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        return layout {
            Text(day.label)
                .font(.subheadline.bold())
                .monospacedDigit()
                .frame(minWidth: 48, minHeight: 44, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(day.entries.enumerated()), id: \.offset) { _, entry in
                    NavigationLink {
                        GoalSteps(taskID: entry.taskID)
                            .toolbar(.visible, for: .navigationBar)
                    } label: {
                        UpcomingEntry(entry: entry)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(day.label)、\(entry.spoken)")
                    .accessibilityHint("工程と行動を開く")
                }
            }
        }
    }
}

private struct UpcomingEntry: View {
    let entry: UpcomingDay.Entry

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: entry.symbol)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(entry.tint)
                .frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: entry.caption)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.text2)
                    .monospacedDigit()
                Text(verbatim: entry.subject)
                    .font(.subheadline.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 4)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.text3)
        }
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .contentShape(Rectangle())
    }
}

private extension UpcomingDay.Entry {
    var symbol: String {
        switch kind {
        case .action: "circle"
        case .milestone: "flag"
        case .deadline: "flag.fill"
        }
    }

    var tint: Color {
        switch kind {
        case .action: Theme.text2
        case .milestone: Theme.lavender
        case .deadline: Theme.action
        }
    }

    var subject: String {
        switch kind {
        case .action(let action, _): action
        case .milestone(let goal): goal
        case .deadline: title
        }
    }

    var caption: String {
        switch kind {
        case .action(_, let tentative):
            return (tentative ? "仮案・" : "") + title
        case .milestone:
            return "中間期限・" + title
        case .deadline(let due):
            let minutes = ClockTime.minutes(due, calendar: Timestamp.planCalendar)
            let time = minutes == 23 * 60 + 59 ? "" : " " + ClockTime.text(minutes: minutes)
            return (minutes < 4 * 60 ? "翌朝締切" : "締切") + time
        }
    }

    var spoken: String { caption + "、" + subject }
}

private struct GoalSteps: View {
    @Environment(Store.self) private var store
    @State private var previousCount: Int?
    let taskID: UUID

    var body: some View {
        ScrollView {
            if let task = store.task(taskID) {
                let now = store.sources.now()
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: task.title).font(.title2.bold())
                        if !task.isDone, let due = task.dueAt {
                            Label("締切　\(HomeCopy.deadline(due, now: now))", systemImage: "flag")
                                .font(.subheadline.weight(.medium))
                                .monospacedDigit()
                                .foregroundStyle(Theme.text2)
                        }
                    }
                    if let outlook = store.shortage(for: taskID) {
                        ShortageCard(outlook: outlook)
                    }
                    if task.isDone {
                        Label("完了しました", systemImage: "checkmark.circle").foregroundStyle(Theme.action)
                    } else if let previousCount, task.doneCount != previousCount {
                        Text(task.progress.spoken).font(.subheadline).foregroundStyle(Theme.action)
                    }
                    TaskDetails(task: task) { previousCount = task.doneCount }
                        .padding(.vertical, 8)
                        .card()
                }
                .padding(20)
            } else {
                ContentUnavailableView("このタスクはありません", systemImage: "checklist")
            }
        }
        .screenBackground()
        .navigationTitle("タスク")
        .navigationBarTitleDisplayMode(.inline)
    }
}
