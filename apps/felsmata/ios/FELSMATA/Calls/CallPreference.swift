import Foundation
import GRDB

struct CallRuleDTO: Codable, Equatable {
    enum Kind: String, Codable { case morning, evening, stopMorning, stopEvening, avoid, missed }
    enum MissedReason: String, Codable { case sleeping, commuting, busy, unnoticed, other }
    var kind: Kind
    var minutes: Int?
    var weekdays: Set<Int>?
    var startMinute: Int?
    var endMinute: Int?
    var blocksTasks: Bool?
    var callKind: CallKind?
    var weekday: Int?
    var at: Int64?
    var reason: MissedReason?
    var preferredMinutes: Int?
    var adjustsTime: Bool?
}

struct PlacementRuleDTO: Codable, Equatable {
    var kind: String
    var weekdays: [Int]?
    var startMinute: Int?
    var endMinute: Int?
    var minutes: Int?

    func block(id: UUID) -> LifeBlock? {
        let days = weekdays.map(Set.init)
        guard days?.count == weekdays?.count else { return nil }
        let schedule: LifeBlock.Schedule
        if kind == "weekly" {
            guard let days, let startMinute, let endMinute, minutes == nil else { return nil }
            schedule = .weekly(weekdays: days, startMinute: startMinute, endMinute: endMinute)
        } else {
            guard let direction = LifeBlock.EventWindow.Direction(rawValue: kind), let minutes else { return nil }
            schedule = .event(.init(direction: direction, minutes: minutes, weekdays: days,
                                    startMinute: startMinute, endMinute: endMinute))
        }
        let block = LifeBlock(id: id, kind: .other, name: "作業を置かない", blocksCalls: false, schedule: schedule)
        return block.isValid ? block : nil
    }
}

extension PlacementRuleDTO {
    init(from decoder: Decoder) throws {
        do {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            self.init(kind: try values.decode(String.self, forKey: .kind),
                      weekdays: try values.decodeIfPresent([Int].self, forKey: .weekdays),
                      startMinute: try values.decodeIfPresent(Int.self, forKey: .startMinute),
                      endMinute: try values.decodeIfPresent(Int.self, forKey: .endMinute),
                      minutes: try values.decodeIfPresent(Int.self, forKey: .minutes))
        } catch {
            self.init(kind: "")
        }
    }
}

enum CallPreference: Equatable {
    case morning(Int?), evening(Int?), avoid(LifeBlock.Schedule, blocksTasks: Bool)
    case missed(CallKind, adjustsTime: Bool)

    init?(_ rule: CallRuleDTO) {
        switch rule.kind {
        case .morning:
            guard let minutes = rule.minutes, (240...780).contains(minutes) else { return nil }
            self = .morning(minutes)
        case .evening:
            guard let minutes = rule.minutes, (1080...1560).contains(minutes) else { return nil }
            self = .evening(minutes)
        case .stopMorning: self = .morning(nil)
        case .stopEvening: self = .evening(nil)
        case .missed:
            guard let kind = rule.callKind, kind == .morning || kind == .evening,
                  let weekday = rule.weekday, (1...7).contains(weekday), let at = rule.at, at >= 0,
                  let reason = rule.reason, rule.preferredMinutes.map({ (0..<1440).contains($0) }) ?? true,
                  rule.minutes == nil, rule.weekdays == nil, rule.startMinute == nil,
                  rule.endMinute == nil, rule.blocksTasks == nil else { return nil }
            let adjustsTime = kind == .morning ? rule.preferredMinutes != nil || reason == .sleeping
                : rule.adjustsTime == true && rule.preferredMinutes != nil
            self = .missed(kind, adjustsTime: adjustsTime)
        case .avoid:
            guard let days = rule.weekdays, let start = rule.startMinute, let end = rule.endMinute,
                  let tasks = rule.blocksTasks else { return nil }
            let schedule = LifeBlock.Schedule.weekly(weekdays: days, startMinute: start, endMinute: end)
            guard LifeBlock(kind: .other, schedule: schedule).isValid else { return nil }
            self = .avoid(schedule, blocksTasks: tasks)
        }
    }

    var symbol: String {
        switch self {
        case .morning: "sunrise"
        case .evening: "moon"
        case .avoid: "phone.down"
        case .missed: "phone.arrow.down.left"
        }
    }

    var title: String {
        func time(_ minutes: Int?) -> String {
            guard let minutes else { return "オフ" }
            return (minutes >= 1440 ? "翌" : "") + ClockTime.text(minutes: minutes)
        }
        switch self {
        case let .morning(minutes): return "朝 \(time(minutes))"
        case let .evening(minutes): return "夜 \(time(minutes))"
        case let .avoid(schedule, _): return schedule.summary
        case let .missed(kind, _): return kind == .morning ? "朝の電話" : "夜の電話"
        }
    }

    var note: String {
        switch self {
        case let .avoid(_, tasks): tasks ? "電話と作業を避ける" : "電話だけ避ける"
        case .missed(_, true): "おまかせのときに反映"
        default: ""
        }
    }
}

extension Store {
    func applyCallPreferences(_ rules: [CallPreference], localBlocks: [LifeBlock]) async throws {
        guard !rules.isEmpty || !localBlocks.isEmpty else { return }
        var patch = ProfilePatch()
        var blocks = localBlocks
        for rule in rules {
            switch rule {
            case let .morning(minutes):
                patch.morningCallMinutes = .some(minutes)
                if minutes != nil { patch.morningCallAuto = false }
            case let .evening(minutes):
                patch.eveningCallMinutes = .some(minutes)
                if minutes != nil { patch.eveningCallAuto = false }
            case .missed: break
            case let .avoid(schedule, tasks):
                blocks.append(LifeBlock(kind: .other, blocksTasks: tasks, blocksCalls: true, schedule: schedule))
            }
        }
        if patch.morningCallMinutes != nil || patch.eveningCallMinutes != nil { try await update(patch) }
        if blocks.isEmpty {
            await scheduleCalls(now: .now)
        } else {
            lifeBlocks = try database.saveCallBlocks(blocks)
            await refreshLifeBlocks(rescheduleCalls: !rules.isEmpty || blocks.contains(where: \.blocksCalls)).value
        }
    }
}

extension LifeBlock.Schedule {
    func sameTaskRule(as other: Self) -> Bool {
        guard case let .event(lhs) = self, case let .event(rhs) = other else { return self == other }
        return lhs.direction == rhs.direction && lhs.weekdays == rhs.weekdays
            && lhs.startMinute == rhs.startMinute && lhs.endMinute == rhs.endMinute
    }
}

extension LocalDatabase {
    func saveCallBlocks(_ changes: [LifeBlock], now: Date = .now) throws -> [LifeBlock] {
        try queue.write { db in
            for change in changes {
                guard change.isValid else { throw LifeSettingsError.invalidSchedule }
                if !change.blocksCalls {
                    if var old = try LifeBlock.fetchAll(db).first(where: {
                        $0.kind == .other && $0.blocksTasks && !$0.blocksCalls && $0.schedule.sameTaskRule(as: change.schedule)
                    }) {
                        old.schedule = change.schedule
                        try old.update(db)
                    } else {
                        try change.save(db)
                    }
                    continue
                }
                guard case let .weekly(days, start, end) = change.schedule else {
                    try change.save(db)
                    continue
                }
                var target = change
                for var old in try LifeBlock.fetchAll(db) where old.kind == .other && old.blocksCalls {
                    guard case let .weekly(previous, from, to) = old.schedule,
                          start == from, end == to, !previous.isDisjoint(with: days),
                          old.name.isEmpty || (days == previous && target.id == change.id) else { continue }
                    let rest = previous.subtracting(days)
                    if rest.isEmpty {
                        if target.id == change.id {
                            target = LifeBlock(id: old.id, kind: .other, name: old.name, blocksTasks: change.blocksTasks, schedule: change.schedule)
                        } else { try old.delete(db) }
                    } else {
                        old.schedule = .weekly(weekdays: rest, startMinute: start, endMinute: end)
                        try old.update(db)
                    }
                }
                try target.save(db)
            }
            let cutoff = now.addingTimeInterval(-7 * 86_400)
            for old in try LifeBlock.fetchAll(db) {
                if case let .once(_, end) = old.schedule, end < cutoff { try old.delete(db) }
            }
            return try LifeBlock.order(Column.rowID).fetchAll(db)
        }
    }
}
