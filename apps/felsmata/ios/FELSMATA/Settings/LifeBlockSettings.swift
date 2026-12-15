import SwiftUI

struct LifeBlockSettings: View {
    @Environment(Store.self) private var store
    @State private var deletionFailed = false

    var body: some View {
        SettingsPage(title: "生活の時間帯") {
            Section {
                if store.lifeBlocks.isEmpty {
                    Text("まだありません").foregroundStyle(Theme.text3)
                }
                ForEach(store.lifeBlocks) { block in
                    if case let .event(rule) = block.schedule {
                        Label {
                            VStack(alignment: .leading) {
                                Text(verbatim: rule.title)
                                Text(verbatim: rule.conditions).font(.footnote).foregroundStyle(Theme.text2)
                            }.monospacedDigit()
                        } icon: {
                            Image(systemName: "calendar.badge.minus")
                        }
                        .accessibilityHint("この時間には作業を置きません")
                    } else {
                        NavigationLink {
                            LifeBlockEditor(block: block)
                        } label: {
                            VStack(alignment: .leading) {
                                Text(verbatim: block.name.isEmpty ? block.kind.label : block.name)
                                Text(verbatim: block.schedule.summary)
                                    .font(.footnote).monospacedDigit().foregroundStyle(Theme.text2)
                            }
                        }
                    }
                }
                .onDelete { offsets in
                    let ids = offsets.map { store.lifeBlocks[$0].id }
                    do {
                        for id in ids { try store.removeLifeBlock(id: id) }
                    } catch {
                        deletionFailed = true
                    }
                }
                NavigationLink {
                    LifeBlockEditor(block: nil)
                } label: {
                    Label("時間帯を追加", systemImage: "plus")
                }
            } footer: {
                if !store.lifeBlocks.isEmpty { Text("左にスワイプすると消せます。") }
            }
            .listRowBackground(Theme.surface2)
            Section {
                NavigationLink("食事と支度") { LifeRoutineEditor(routine: store.lifeRoutine) }
            }
            .listRowBackground(Theme.surface2)
        }
        .alert("時間帯を消せませんでした", isPresented: $deletionFailed) {
            Button("閉じる", role: .cancel) {}
        }
    }
}

extension LifeBlock.Kind {
    var label: String {
        switch self {
        case .coreTime: "コアタイム"
        case .experiment: "実験"
        case .leisure: "遊ぶ予定"
        case .other: "そのほか"
        }
    }
}

extension LifeBlock.Schedule {
    static let weekdayNames = ["日", "月", "火", "水", "木", "金", "土"]

    static func weekdayText(_ weekdays: Set<Int>) -> String {
        (1...7).filter { weekdays.contains($0) }.map { weekdayNames[$0 - 1] }.joined(separator: "・")
    }

    static func hours(_ start: Int, _ end: Int) -> String {
        let nextDay = end < start ? "翌" : ""
        return "\(ClockTime.text(minutes: start))–\(nextDay)\(ClockTime.text(minutes: end))"
    }

    var summary: String {
        switch self {
        case let .event(rule):
            return "\(rule.title)　\(rule.conditions)"
        case let .weekly(weekdays, start, end):
            return "毎週\(Self.weekdayText(weekdays))　\(Self.hours(start, end))"
        case let .once(start, end):
            let calendar = Timestamp.planCalendar
            let style = Date.FormatStyle(date: .numeric, time: .shortened, calendar: calendar, timeZone: calendar.timeZone)
            let endText = calendar.isDate(start, inSameDayAs: end)
                ? ClockTime.text(minutes: ClockTime.minutes(end, calendar: calendar))
                : end.formatted(style)
            return "\(start.formatted(style))–\(endText)"
        }
    }
}

extension LifeBlock.EventWindow {
    var title: String { "予定の\(direction == .before ? "前" : "後") \(minutes)分" }

    var conditions: String {
        let days = weekdays.map(LifeBlock.Schedule.weekdayText)
        let hours = startMinute.flatMap { start in endMinute.map { LifeBlock.Schedule.hours(start, $0) } }
        let filters = [days, hours].compactMap { $0 }
        return filters.isEmpty ? "すべての予定" : filters.joined(separator: "　")
    }
}
