import Foundation

struct CallSlotContext: Codable {
    struct Window: Codable {
        var start: Date
        var end: Date
    }

    struct Day: Codable {
        var start: Date
        var end: Date
        var bedtimeAt: Date
        var free: [Window]
        var focus: [Window]
        var busy: [FutureBusyInterval]
        var remainingFocusBlocks: Int
        var blockMinutes: Int
        var breakMinutes: Int

        /// 今日この先に置ける分数。`blockMinutes` は、枠の数を数えるときの1回の長さ。
        var remainingMinutes: Int { max(0, remainingFocusBlocks * blockMinutes) }

        mutating func reserve(start: Date, minutes: Int, rest: Bool) {
            guard self.start <= start, start < end else { return }
            let minute = start..<start.addingTimeInterval(60)
            if !rest, focus.contains(where: { minute.contains($0.start) }) { return }
            let finish = start.addingTimeInterval(TimeInterval(rest ? 20 : minutes) * 60)
            let until = rest ? finish : finish.addingTimeInterval(TimeInterval(breakMinutes) * 60)
            if !rest {
                focus.append(Window(start: start, end: finish))
                remainingFocusBlocks = max(0, remainingMinutes - minutes) / max(1, blockMinutes)
            }
            free = free.flatMap { window -> [Window] in
                guard start < window.end, window.start < until else { return [window] }
                var result: [Window] = []
                if window.start < start { result.append(Window(start: window.start, end: start)) }
                if until < window.end { result.append(Window(start: until, end: window.end)) }
                return result
            }
        }
    }

    var timeZone: String
    var days: [Day]
}

struct CallToolReply: Equatable {
    let text: String
    var isError = false
}

struct CallSlotTools {
    private struct Arguments: Decodable {
        let start: String?
        let after: String?
        let minutes: Int

        enum Key: CodingKey { case start, after, minutes }

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: Key.self)
            start = fields.contains(.start) ? try fields.decode(String.self, forKey: .start) : nil
            after = fields.contains(.after) ? try fields.decode(String.self, forKey: .after) : nil
            minutes = try fields.contains(.minutes) ? fields.decode(Int.self, forKey: .minutes) : FocusSessionLog.focusMinutes
        }
    }

    private let clock = DateFormatter()
    private var days: [CallSlotContext.Day] = []
    /// 置けると答えた時刻と、そのとき聞かれた行動の分数。
    private var offered: [Date: Int] = [:]

    init(context: CallSlotContext? = nil) {
        guard let context, let zone = TimeZone(identifier: context.timeZone) else { return }
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.calendar = Calendar(identifier: .gregorian)
        clock.timeZone = zone
        clock.dateFormat = "yyyy-MM-dd HH:mm"
        days = context.days
    }

    mutating func reserve(start text: String, rest: Bool) {
        guard !days.isEmpty, let start = parse(text) else { return }
        for index in days.indices {
            days[index].reserve(start: start, minutes: offered[start] ?? days[index].blockMinutes, rest: rest)
        }
    }

    mutating func reply(name: String, parameters: Data, now: Date) -> CallToolReply {
        guard !days.isEmpty else {
            return CallToolReply(text: "空き時間を確認できない", isError: true)
        }
        let invalid = CallToolReply(text: "日時か分数が正しくない", isError: true)
        do {
            let args = try JSONDecoder().decode(Arguments.self, from: parameters)
            guard FocusSessionLog.allowedMinutes.contains(args.minutes) else { return invalid }
            switch name {
            case "check_slot":
                guard args.after == nil, let text = args.start, let start = parse(text) else { return invalid }
                let result = check(start, minutes: args.minutes, now: now)
                for slot in result.slots { offered[slot] = args.minutes }
                return CallToolReply(text: result.text)
            case "find_slots":
                guard args.start == nil else { return invalid }
                var after = now
                if let text = args.after {
                    guard let time = parse(text) else { return invalid }
                    after = max(now, time)
                }
                let slots = candidates(after: after, minutes: args.minutes)
                for slot in slots { offered[slot] = args.minutes }
                return CallToolReply(text: slots.isEmpty ? "置ける候補なし" : "候補: " + list(slots, now: now))
            default:
                return CallToolReply(text: "対応していない道具", isError: true)
            }
        } catch {
            return invalid
        }
    }

    private func parse(_ text: String) -> Date? {
        guard text.utf8.count == 16, let date = clock.date(from: text), clock.string(from: date) == text else { return nil }
        return date
    }

    private func display(_ date: Date, now: Date) -> String {
        let value = clock.string(from: date)
        return value.prefix(10) == clock.string(from: now).prefix(10) ? String(value.suffix(5)) : value
    }

    private func list(_ dates: [Date], now: Date) -> String {
        dates.map { display($0, now: now) }.joined(separator: "、")
    }

    private func check(_ start: Date, minutes: Int, now: Date) -> (text: String, slots: [Date]) {
        let end = start.addingTimeInterval(TimeInterval(minutes) * 60)
        let reason: String
        if start < now {
            reason = "過ぎた時刻"
        } else if let day = days.first(where: { $0.start <= start && start < $0.end }) {
            let name = day.start <= now ? "今日" : "その日"
            if end > day.bedtimeAt {
                reason = "就寝を過ぎる"
            } else if day.remainingMinutes <= 0 {
                reason = name + "の上限に達している"
            } else if minutes > day.remainingMinutes {
                reason = "\(name)置けるのはあと\(day.remainingMinutes)分"
            } else if day.free.contains(where: { $0.start <= start && end <= $0.end }) {
                return ("置ける", [start])
            } else if let busy = day.busy.first(where: { start < $0.end && $0.start < end }) {
                reason = busy.noTaskOnly == true ? "作業を置かない時間"
                    : "\(display(busy.start, now: now))-\(display(busy.end, now: now)) の予定と重なる"
            } else if day.focus.contains(where: { start < $0.end && $0.start < end }) {
                reason = "すでに置いた集中と重なる"
            } else {
                reason = "作業を置かない時間"
            }
        } else {
            return ("置けない: その日の空きは未確認", [])
        }
        let alternatives = candidates(after: now, minutes: minutes, near: start)
        return ("置けない: \(reason)。" + (alternatives.isEmpty ? "候補なし" : "近い候補: " + list(alternatives, now: now)), alternatives)
    }

    private func candidates(after: Date, minutes: Int, near: Date? = nil) -> [Date] {
        let duration = TimeInterval(minutes) * 60
        var starts: [Date] = []
        for day in days where minutes <= day.remainingMinutes {
            for window in day.free {
                let lower = max(after, window.start)
                let first = Date(timeIntervalSince1970: ceil(lower.timeIntervalSince1970 / 60) * 60)
                let upper = min(window.end, day.bedtimeAt).addingTimeInterval(-duration)
                let last = Date(timeIntervalSince1970: floor(upper.timeIntervalSince1970 / 60) * 60)
                guard first <= last else { continue }
                if let near {
                    starts.append(min(max(first, near), last))
                } else {
                    let spacing = duration + TimeInterval(day.breakMinutes) * 60
                    for index in 0..<3 {
                        let start = first.addingTimeInterval(TimeInterval(index) * spacing)
                        if start <= last { starts.append(start) }
                    }
                }
            }
        }
        starts.sort { a, b in
            if let near {
                let left = abs(a.timeIntervalSince(near)), right = abs(b.timeIntervalSince(near))
                if left != right { return left < right }
            }
            return a < b
        }
        return Array(starts.prefix(3))
    }
}
