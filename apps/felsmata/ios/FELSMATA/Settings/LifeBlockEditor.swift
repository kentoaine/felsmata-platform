import SwiftUI

struct LifeBlockEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var draft: LifeBlockDraft
    @State private var saveFailed = false

    init(block: LifeBlock?) {
        _draft = State(initialValue: LifeBlockDraft(block: block))
    }

    var body: some View {
        SettingsPage(title: draft.isNew ? "時間帯を追加" : "時間帯を編集") {
            Section {
                Picker("種類", selection: $draft.kind) {
                    ForEach(LifeBlock.Kind.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                TextField("名前（任意）", text: $draft.name)
                Picker("場所", selection: $draft.place) {
                    Text("指定なし").tag(PlaceLabel?.none)
                    ForEach(PlaceLabel.allCases, id: \.self) { place in
                        Label(place.rawValue, systemImage: place.symbol).tag(Optional(place))
                    }
                }
            } footer: {
                Text("名前はこのiPhoneにだけ保存します。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                if draft.kind == .coreTime {
                    Text("コアタイムの間もタスクは置きます。")
                } else {
                    Toggle("タスクを置かない", isOn: $draft.blocksTasks)
                }
                Toggle("電話を避ける", isOn: $draft.blocksCalls)
            } header: {
                Text("この時間の扱い")
            } footer: {
                if draft.blocksCalls { Text("この時間帯は自動の電話と予定後の通知を控えます。") }
            }
            .tint(Theme.fill)
            .listRowBackground(Theme.surface2)
            Section {
                Picker("繰り返し", selection: $draft.isWeekly) {
                    Text("毎週").tag(true)
                    Text("一度きり").tag(false)
                }
                LifeBlockTimeFields(draft: $draft)
            } footer: {
                if let note = draft.scheduleNote { Text(note) }
            }
            .listRowBackground(Theme.surface2)
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("保存") { save() }
                    .disabled(!draft.block.isValid)
            }
        }
        .alert("時間帯を保存できませんでした", isPresented: $saveFailed) {
            Button("閉じる", role: .cancel) {}
        }
    }

    private func save() {
        do {
            try store.saveLifeBlock(draft.block)
            dismiss()
        } catch {
            saveFailed = true
        }
    }
}

/// 曜日と開始・終了の入力。時刻は計画と同じ時間帯で読む。
struct LifeBlockTimeFields: View {
    @Binding var draft: LifeBlockDraft

    var body: some View {
        Group {
            if draft.isWeekly {
                Menu {
                    ForEach(1...7, id: \.self) { day in
                        Toggle("\(LifeBlock.Schedule.weekdayNames[day - 1])曜日", isOn: weekdaySelection(day))
                    }
                } label: {
                    LabeledContent("曜日", value: draft.weekdays.isEmpty ? "選ぶ" : LifeBlock.Schedule.weekdayText(draft.weekdays))
                }
                .menuActionDismissBehavior(.disabled)
            }
            let components: DatePickerComponents = draft.isWeekly ? .hourAndMinute : [.date, .hourAndMinute]
            DatePicker("開始", selection: $draft.start, displayedComponents: components)
            DatePicker("終了", selection: $draft.end, displayedComponents: components)
        }
        .environment(\.timeZone, Timestamp.planCalendar.timeZone)
    }

    private func weekdaySelection(_ day: Int) -> Binding<Bool> {
        Binding {
            draft.weekdays.contains(day)
        } set: { selected in
            if selected { draft.weekdays.insert(day) } else { draft.weekdays.remove(day) }
        }
    }
}

struct LifeBlockDraft {
    let id: UUID
    let isNew: Bool
    var kind: LifeBlock.Kind {
        didSet {
            if isNew && kind != oldValue {
                blocksTasks = true
                blocksCalls = true
            }
        }
    }
    var name: String
    var place: PlaceLabel?
    private var taskChoice: Bool
    var blocksCalls: Bool
    private var weeklyChoice: Bool?
    private var eventRule: LifeBlock?
    var weekdays: Set<Int>
    var start: Date
    var end: Date

    var blocksTasks: Bool {
        get { kind.blocksTasks(taskChoice) }
        set { taskChoice = kind.blocksTasks(newValue) }
    }

    var isWeekly: Bool {
        get { weeklyChoice ?? (kind == .coreTime) }
        set { weeklyChoice = newValue }
    }

    init(block original: LifeBlock?) {
        let calendar = Timestamp.planCalendar
        let weekday = calendar.component(.weekday, from: .now)
        let block = original ?? LifeBlock(kind: .coreTime, schedule: .weekly(weekdays: [weekday], startMinute: 540, endMinute: 600))
        id = block.id
        isNew = original == nil
        kind = block.kind
        name = block.name
        place = block.place
        taskChoice = block.blocksTasks
        blocksCalls = block.blocksCalls
        switch block.schedule {
        case let .weekly(days, startMinute, endMinute):
            weeklyChoice = isNew ? nil : true
            weekdays = days
            start = ClockTime.date(minutes: startMinute, calendar: calendar)
            end = ClockTime.date(minutes: endMinute, calendar: calendar)
            if endMinute < startMinute { end.addTimeInterval(24 * 3600) }
        case let .event(rule):
            eventRule = block
            weekdays = rule.weekdays ?? Set(1...7)
            start = ClockTime.date(minutes: rule.startMinute ?? 0, calendar: calendar)
            end = ClockTime.date(minutes: rule.endMinute ?? 0, calendar: calendar)
        case let .once(startDate, endDate):
            weeklyChoice = false
            weekdays = [calendar.component(.weekday, from: startDate)]
            start = startDate
            end = endDate
        }
    }

    private var startMinute: Int { ClockTime.minutes(start, calendar: Timestamp.planCalendar) }
    private var endMinute: Int { ClockTime.minutes(end, calendar: Timestamp.planCalendar) }

    var block: LifeBlock {
        if let eventRule { return eventRule }
        let schedule: LifeBlock.Schedule = isWeekly
            ? .weekly(weekdays: weekdays, startMinute: startMinute, endMinute: endMinute)
            : .once(start: start, end: end)
        return LifeBlock(id: id, kind: kind, name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                         place: place, blocksTasks: blocksTasks, blocksCalls: blocksCalls, schedule: schedule)
    }

    var scheduleNote: String? {
        if isWeekly {
            if weekdays.isEmpty { return "曜日を選んでください。" }
            if startMinute == endMinute { return "開始と終了を別の時刻にしてください。" }
            if endMinute < startMinute { return "終了は翌日です。" }
        } else if end <= start {
            return "終了を開始より後にしてください。"
        }
        return nil
    }
}
