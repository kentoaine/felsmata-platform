import Foundation

struct QuickTaskDraft {
    struct Suggestion {
        let expression: String
        let title: String
        let date: Date
        let timed: Bool
        let starts: Bool
    }

    private(set) var text = ""
    private(set) var suggestion: Suggestion?
    private var dismissed: String?

    var title: String { suggestion?.title ?? text.trimmingCharacters(in: .whitespacesAndNewlines) }

    mutating func edit(_ value: String, now: Date = .now, calendar: Calendar = Timestamp.localCalendar) {
        text = value
        let parsed = Self.parse(value.trimmingCharacters(in: .whitespacesAndNewlines), now: now, calendar: calendar)
        if parsed?.expression != dismissed { dismissed = nil }
        suggestion = dismissed == nil ? parsed : nil
    }

    mutating func removeSuggestion() {
        dismissed = suggestion?.expression
        suggestion = nil
    }

    func input(categoryID: UUID?, now: Date = .now, calendar: Calendar = Timestamp.localCalendar) -> NewTaskInput? {
        let draft = TaskAddDraft(title: title, hasDue: suggestion?.starts == false,
                                 due: suggestion?.date ?? now, plannedAt: suggestion?.starts == true ? suggestion?.date : nil)
        guard draft.canSave(spec: nil, now: now) else { return nil }
        var input = draft.input(categoryID: categoryID, calendar: calendar)
        if let suggestion, suggestion.timed, !suggestion.starts { input.dueAt = suggestion.date }
        return input
    }

    private static func parse(_ text: String, now: Date, calendar: Calendar) -> Suggestion? {
        guard !text.isEmpty, text.utf16.count <= TaskField.title.limit + 32 else { return nil }
        let pattern = #/
            (?: ^ | \h+ )
            (?:
                (?<relative>明後日|明日|今日)
                | (?:(?<week>再来週|来週)の?)? (?<weekday>[日月火水木金土])曜日?
                | (?<month>[0-9０-９]{1,2})月(?<day>[0-9０-９]{1,2})日
            )?
            (?: \h* (?<hour>[0-9０-９]{1,2})時 (?<minute>半|[0-9０-９]{1,2}分)? )?
            (?: \h* (?<mark>までに?|から) )?
        /#
        let matches = text.matches(of: pattern).filter {
            $0.relative != nil || $0.weekday != nil || $0.month != nil || $0.hour != nil
        }
        guard matches.count == 1, let match = matches.first else { return nil }
        let title: String
        if match.range.lowerBound == text.startIndex {
            let rest = text[match.range.upperBound...]
            guard rest.first?.isWhitespace == true || (match.mark != nil && rest.first != "の") else { return nil }
            title = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            guard match.range.upperBound == text.endIndex else { return nil }
            title = text[..<match.range.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let starts = match.mark == "から"
        guard !title.isEmpty, !starts || match.hour != nil,
              title.firstMatch(of: /^[0-9０-９]{1,2}時/) == nil else { return nil }
        func number(_ part: Substring) -> Int? { Int(TaskAddDraft.asciiDigits(String(part))) }
        let today = calendar.startOfDay(for: now)
        var parts = DateComponents()
        if let relative = match.relative {
            let offset = relative == "今日" ? 0 : relative == "明日" ? 1 : 2
            guard let day = calendar.date(byAdding: .day, value: offset, to: today) else { return nil }
            parts = calendar.dateComponents([.year, .month, .day], from: day)
        } else if let weekday = match.weekday, let index = LifeBlock.Schedule.weekdayNames.firstIndex(of: String(weekday)) {
            if let week = match.week {
                guard let start = calendar.dateInterval(of: .weekOfYear, for: today)?.start else { return nil }
                let weekdayOffset = (index + 1 - calendar.firstWeekday + 7) % 7
                let days = (week == "来週" ? 7 : 14) + weekdayOffset
                guard let day = calendar.date(byAdding: .day, value: days, to: start) else { return nil }
                parts = calendar.dateComponents([.year, .month, .day], from: day)
            } else {
                parts.weekday = index + 1
            }
        } else if let month = match.month, let day = match.day {
            guard let m = number(month), let d = number(day), (1...12).contains(m), (1...31).contains(d) else { return nil }
            parts.month = m
            parts.day = d
        }
        let hour = match.hour.flatMap(number) ?? 0
        let minute = match.minute == "半" ? 30 : match.minute.flatMap(number) ?? 0
        guard hour < 24, minute < 60 else { return nil }
        parts.hour = hour
        parts.minute = minute
        parts.second = 0
        let after = match.hour == nil ? today.addingTimeInterval(-1) : now
        guard let date = calendar.nextDate(after: after, matching: parts, matchingPolicy: .strict),
              calendar.component(.year, from: date) <= calendar.component(.year, from: now) + 1 else { return nil }
        return Suggestion(expression: match.0.trimmingCharacters(in: .whitespaces), title: title,
                          date: date, timed: match.hour != nil, starts: starts)
    }
}
