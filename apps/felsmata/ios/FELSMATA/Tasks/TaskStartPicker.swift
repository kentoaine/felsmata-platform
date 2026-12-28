import SwiftUI

enum TaskDateField: String, Identifiable {
    case deadline, start
    var id: Self { self }
}

enum TaskStartStatus: Equatable {
    case automatic, fixed(String), elapsed

    init(_ plannedAt: Date?, now: Date) {
        guard let plannedAt else {
            self = .automatic
            return
        }
        self = TaskMapping.startText(plannedAt, now: now).map(Self.fixed) ?? .elapsed
    }

    var isUpcoming: Bool {
        if case .fixed = self { return true }
        return false
    }

    var text: String {
        switch self {
        case .automatic: "おまかせ"
        case .fixed(let time): "\(time)から"
        case .elapsed: "開始予定を過ぎました"
        }
    }

    var accessibilityLabel: String {
        if case let .fixed(time) = self { return "\(time)に始める" }
        return "始める時刻を設定"
    }
}

struct TaskDeadlinePicker: View {
    @Environment(\.dismiss) private var dismiss
    let dueAt: Date?
    var earliest: Date?
    let save: (Date?) -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: 8) {
                TaskCalendar(date: dueAt, earliest: earliest) { day in
                    if let date = TaskDeadline.date(on: day, preserving: dueAt) { commit(date) }
                }
                if let dueAt, let day = TaskDeadline.date(on: dueAt),
                   !Calendar.current.isDate(day, equalTo: dueAt, toGranularity: .minute) {
                    Button("締切を日付だけにする") { commit(day) }
                        .frame(minHeight: 44)
                }
            }
            .padding(.horizontal, 16)
            .screenBackground()
            .navigationTitle("締切")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
                if dueAt != nil {
                    ToolbarItem(placement: .confirmationAction) { Button("締切なし") { commit(nil) } }
                }
            }
        }
        .presentationDetents([.height(480), .large])
    }

    private func commit(_ date: Date?) {
        if date != dueAt { save(date) }
        dismiss()
    }
}

struct TaskStartHint: View {
    let start: Date

    var body: some View {
        let reminder = start.addingTimeInterval(NotStarted.promptDelay.lowerBound)
        let time = TaskMapping.dueText(reminder, now: .now, includingTime: true)
        Label("始めていなければ\(time)ごろに電話が来ることがあります", systemImage: "phone")
            .font(.caption)
            .foregroundStyle(Theme.text2)
    }
}

struct TaskStartPicker: View {
    @Environment(\.dismiss) private var dismiss
    let plannedAt: Date?
    let save: (Date?) -> Void
    @State private var selection: Date
    @State private var now = Date.now

    init(plannedAt: Date?, save: @escaping (Date?) -> Void) {
        self.plannedAt = plannedAt
        self.save = save
        _selection = State(initialValue: TaskStartTime.proposed(plannedAt))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    if plannedAt != nil {
                        Button("おまかせに戻す", systemImage: "arrow.counterclockwise") { commit(nil) }
                            .frame(minHeight: 44)
                            .accessibilityHint("開始時刻の固定だけを解除します")
                            .accessibilityIdentifier("task-start-clear")
                    }
                    TaskCalendar(date: selection, earliest: Calendar.current.startOfDay(for: now)) { day in
                        if let changed = TaskDeadline.date(on: day, preserving: selection) {
                            selection = changed
                        }
                    }
                    .frame(minHeight: 340)
                    DatePicker("開始時刻", selection: $selection, displayedComponents: .hourAndMinute)
                        .accessibilityIdentifier("task-start-time")
                    if selection <= now {
                        Text("選んだ開始時刻を過ぎています").font(.footnote).foregroundStyle(Theme.text2)
                    } else {
                        TaskStartHint(start: selection)
                    }
                }
                .padding(.horizontal, 16)
            }
            .screenBackground()
            .navigationTitle("開始時刻の固定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("固定する") { commit(selection) }
                        .disabled(selection <= now)
                        .accessibilityIdentifier("task-start-save")
                }
            }
        }
        .presentationDetents([.height(600), .large])
    }

    private func commit(_ date: Date?) {
        now = .now
        if let date, date <= now { return }
        if date != plannedAt { save(date) }
        dismiss()
    }
}
