import Foundation

/// 通話で「この予定のあと」と言えるように渡す、カレンダーの予定 1 件。サーバーは通話の資料に使うだけで、保存しない。
struct CallEventTitle: Encodable, Equatable {
    static let limit = 40
    static let textLimit = 40

    let start: Date
    let title: String

    static func select(from events: [BusyInterval], in window: Range<Date>) -> [CallEventTitle] {
        events.filter { $0.noTaskOnly != true && $0.start < $0.end && $0.end > window.lowerBound && $0.start < window.upperBound }
            .sorted { $0.start < $1.start }
            .compactMap { event in
                let title = event.title.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: textLimit)
                return title.isEmpty ? nil : CallEventTitle(start: event.start, title: title)
            }
            .prefix(limit).map { $0 }
    }
}

extension Store {
    /// 今日と明日の予定の題名。「AI の利用」に同意し、カレンダーを許可しているあいだだけ渡す。
    func callEventTitles(at now: Date) -> [CallEventTitle] {
        guard profile?.allowsAdditionalAI == true, sources.calendarAvailable(),
              let today = LifeBlockSchedule.planWindow(now: now),
              let end = Timestamp.planCalendar.date(byAdding: .day, value: 1, to: today.upperBound) else { return [] }
        return CallEventTitle.select(from: sources.events(today.lowerBound, end), in: today.lowerBound..<end)
    }
}
