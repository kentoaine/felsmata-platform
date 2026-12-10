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

    fileprivate var summary: String {
        switch self {
        case let .weekly(weekdays, start, end):
            let nextDay = end < start ? "翌" : ""
            return "毎週\(Self.weekdayText(weekdays))　\(ClockTime.text(minutes: start))–\(nextDay)\(ClockTime.text(minutes: end))"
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
