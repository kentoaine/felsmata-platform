import CryptoKit
import Foundation

struct LifeBlock: Codable, Equatable, Identifiable {
    enum Kind: String, Codable, CaseIterable {
        case coreTime, experiment, leisure, other

        func blocksTasks(_ requested: Bool) -> Bool { self != .coreTime && requested }
    }

    struct EventWindow: Codable, Equatable {
        enum Direction: String, Codable { case before, after }

        let direction: Direction
        let minutes: Int
        var weekdays: Set<Int>?
        var startMinute: Int?
        var endMinute: Int?

        var isValid: Bool {
            guard (10...90).contains(minutes) else { return false }
            if let days = weekdays, days.isEmpty || !days.isSubset(of: 1...7) { return false }
            guard let startMinute, let endMinute else { return startMinute == nil && endMinute == nil }
            return Schedule.validHours(startMinute, endMinute)
        }

        /// 条件は予定の開始（前）か終了（後）で判定。日またぎの時間帯は始まる曜日に属する。
        func matches(_ date: Date, calendar: Calendar) -> Bool {
            var day = calendar.component(.weekday, from: date)
            if let start = startMinute, let end = endMinute {
                let minute = ClockTime.minutes(date, calendar: calendar)
                if start < end {
                    guard (start..<end).contains(minute) else { return false }
                } else if minute < end {
                    day = day == 1 ? 7 : day - 1
                } else if minute < start { return false }
            }
            return weekdays?.contains(day) ?? true
        }
    }

    enum Schedule: Codable, Equatable {
        static let weekdayNames = ["日", "月", "火", "水", "木", "金", "土"]

        /// 曜日は Calendar の weekday（日曜が 1）、時刻は東京の 0 時からの分。
        case weekly(weekdays: Set<Int>, startMinute: Int, endMinute: Int)
        case once(start: Date, end: Date)
        case event(EventWindow)

        static func validHours(_ start: Int, _ end: Int) -> Bool {
            (0..<1440).contains(start) && (0..<1440).contains(end) && start != end
        }
    }

    /// 終わりを聞いていない一度きりの予定の長さ。
    static let oneOffDuration: TimeInterval = 2 * 60 * 60

    let id: UUID
    let kind: Kind
    var name: String
    var place: PlaceLabel?
    let blocksTasks: Bool
    let blocksCalls: Bool
    var schedule: Schedule

    init(id: UUID = UUID(), kind: Kind, name: String = "", place: PlaceLabel? = nil, blocksTasks: Bool = true,
         blocksCalls: Bool = true, schedule: Schedule) {
        self.id = id
        self.kind = kind
        self.name = name
        self.place = place
        self.blocksTasks = kind.blocksTasks(blocksTasks)
        self.blocksCalls = blocksCalls
        self.schedule = schedule
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(id: values.decode(UUID.self, forKey: .id),
                      kind: values.decode(Kind.self, forKey: .kind),
                      name: values.decode(String.self, forKey: .name),
                      place: values.decodeIfPresent(PlaceLabel.self, forKey: .place),
                      blocksTasks: values.decode(Bool.self, forKey: .blocksTasks),
                      blocksCalls: values.decode(Bool.self, forKey: .blocksCalls),
                      schedule: values.decode(Schedule.self, forKey: .schedule))
    }

    var isValid: Bool {
        switch schedule {
        case let .weekly(weekdays, start, end):
            return !weekdays.isEmpty && weekdays.isSubset(of: 1...7)
                && Schedule.validHours(start, end)
        case let .event(rule):
            return kind == .other && blocksTasks && !blocksCalls && rule.isValid
        case let .once(start, end):
            return start < end
        }
    }
}

extension LifeBlock {
    /// 同じ時間が、もうカレンダーかほかの時間帯に入っているとき true。
    func isCovered(by blocks: [LifeBlock], events: [BusyInterval]) -> Bool {
        if case let .once(start, _) = schedule,
           events.contains(where: { $0.noTaskOnly != true && $0.start == start }) { return true }
        return blocks.contains {
            $0.id != id && $0.schedule == schedule && $0.blocksTasks && ($0.blocksCalls || !blocksCalls)
        }
    }
}

struct LifeRoutine: Codable, Equatable {
    var breakfast: Int?
    var lunch: Int?
    var dinner: Int?
    var prepMinutes: Int?

    var isValid: Bool {
        [breakfast, lunch, dinner].compactMap { $0 }.allSatisfy((0..<1440).contains)
            && (prepMinutes.map((0...180).contains) ?? true)
    }
}

extension UUID {
    /// 同じ文字列からは、いつも同じ ID を作る。
    init(derivedFrom text: String) {
        let bytes = Array(SHA256.hash(data: Data(text.utf8)).prefix(16))
        self = bytes.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
    }
}
