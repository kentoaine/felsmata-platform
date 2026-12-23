import SwiftUI

struct TaskStartHint: View {
    let start: Date

    var body: some View {
        let reminder = start.addingTimeInterval(5 * 60)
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
                    TaskCalendar(date: selection, earliest: Calendar.current.startOfDay(for: now)) { day in
                        if let changed = TaskDeadline.date(on: day, preserving: selection) {
                            selection = changed
                        }
                    }
                    .frame(minHeight: 340)
                    DatePicker("時刻", selection: $selection, displayedComponents: .hourAndMinute)
                        .accessibilityIdentifier("task-start-time")
                    if selection <= now {
                        Text("これからの時刻を選んでください").font(.footnote).foregroundStyle(Theme.text2)
                    } else {
                        TaskStartHint(start: selection)
                    }
                    if plannedAt != nil {
                        Button("始める時刻を解除") { commit(nil) }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("task-start-clear")
                    }
                }
                .padding(.horizontal, 16)
            }
            .navigationTitle("始める時刻")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("決定") { commit(selection) }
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
