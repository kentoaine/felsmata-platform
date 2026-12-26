import Foundation

enum PlaceKind: String, Codable {
    case home, work, away, other
}

struct PlaceTag: Codable, Equatable {
    let kind: PlaceKind
}

struct BusyInterval: Codable, Equatable {
    var start: Date
    var end: Date
    var title: String
    var noTaskOnly: Bool?
    var place: CalendarPlace?

    private enum CodingKeys: CodingKey { case start, end, title, noTaskOnly }
}

struct PlanBlock: Codable, Equatable {
    struct Location: Codable, Equatable {
        var kind: String
        var name: String?
        var reason: String?

        var label: PlaceLabel? { PlaceLabel.allCases.first { $0.kind.rawValue == kind } }
        var suits: Bool { reason == "memory_suits" || reason == "record_suits" }
    }

    var kind: String
    var start: Double
    var end: Double
    var taskId: UUID?
    var stepId: UUID?
    var title: String
    var `where`: Location?

    var startDate: Date { Date(timeIntervalSince1970: start / 1000) }
    var endDate: Date { Date(timeIntervalSince1970: end / 1000) }
    var minutes: Int { Int(((end - start) / 60_000).rounded()) }
}

struct DayPlanDTO: Codable, Equatable {
    var date: String
    var level: String
    var blocks: [PlanBlock]
    var events: [BusyInterval]
    var windDownAt: Date
    var bedtimeAt: Date
    var sleepDebtMinutes: Int
    var spread: [SpreadDTO]?
    var actionCount: Int?
    var nextAction: PlannedAction?
    var decision: DayDecision?
    var capacity: PlanCapacity?
}

struct SpreadStepDTO: Codable, Equatable {
    var actionId: UUID
    var minutes: Double
    var continued: Bool
}

struct SpreadDayDTO: Codable, Equatable {
    var date: String
    var actionCount: Int?
    var minutes: Double?
    var steps: [SpreadStepDTO]?
}

struct SpreadDTO: Codable, Equatable {
    var taskId: UUID
    var dueAt: Date?
    var remainingActions: Int?
    var todayActions: Int?
    var days: [SpreadDayDTO]
    var unplacedActions: Int?
    var horizonComplete: Bool
    var unplacedMinutes: Double?
}
