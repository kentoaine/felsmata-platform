import Foundation

struct LifeBlock: Codable, Equatable, Identifiable {
    enum Kind: String, Codable, CaseIterable {
        case coreTime, experiment, leisure, other

        func blocksTasks(_ requested: Bool) -> Bool { self != .coreTime && requested }
        func blocksCalls(_ requested: Bool) -> Bool { self == .coreTime || requested }
    }

    enum Schedule: Codable, Equatable {
        /// 曜日は Calendar の weekday（日曜が 1）、時刻は東京の 0 時からの分。
        case weekly(weekdays: Set<Int>, startMinute: Int, endMinute: Int)
        case once(start: Date, end: Date)
    }

    let id: UUID
    let kind: Kind
    var name: String
    let blocksTasks: Bool
    let blocksCalls: Bool
    var schedule: Schedule

    init(id: UUID = UUID(), kind: Kind, name: String = "", blocksTasks: Bool = true,
         blocksCalls: Bool = true, schedule: Schedule) {
        self.id = id
        self.kind = kind
        self.name = name
        self.blocksTasks = kind.blocksTasks(blocksTasks)
        self.blocksCalls = kind.blocksCalls(blocksCalls)
        self.schedule = schedule
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(id: values.decode(UUID.self, forKey: .id),
                      kind: values.decode(Kind.self, forKey: .kind),
                      name: values.decode(String.self, forKey: .name),
                      blocksTasks: values.decode(Bool.self, forKey: .blocksTasks),
                      blocksCalls: values.decode(Bool.self, forKey: .blocksCalls),
                      schedule: values.decode(Schedule.self, forKey: .schedule))
    }

    var isValid: Bool {
        switch schedule {
        case let .weekly(weekdays, start, end):
            return !weekdays.isEmpty && weekdays.isSubset(of: 1...7)
                && (0..<1440).contains(start) && (0..<1440).contains(end) && start != end
        case let .once(start, end):
            return start < end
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
