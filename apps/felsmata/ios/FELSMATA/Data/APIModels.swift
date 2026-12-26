import Foundation

// felsmata-api（backend/api）とやり取りする形。サーバーの行は snake_case、それ以外は camelCase で届く。

struct ProfileDTO: Codable, Equatable {
    var userId: UUID
    var displayName: String
    var lifeContext: String
    var bedtimeMinutes: Int
    var wakeMinutes: Int
    var morningCallMinutes: Int?
    var morningCallAuto: Bool?
    var eveningCallMinutes: Int?
    var eveningCallAuto: Bool?
    /// 朝・夜・予定のあとに、アプリの側から電話を鳴らしてよいか。返さないサーバーでは切。
    var ringForCalls: Bool?
    var metricSources: MetricSources
    var onboardedAt: String?
    var aiConsentVersion: String?
    var aiConsentAt: String?

    var ringsForCalls: Bool { ringForCalls == true }

    var allowsAdditionalAI: Bool {
        aiConsentVersion == AIConsent.currentVersion && aiConsentAt.flatMap(Timestamp.parse) != nil
    }
}

struct AIConsent: Codable {
    static let currentVersion = "ai-v2"
    let enabled: Bool
    let version: String?

    init(enabled: Bool) {
        self.enabled = enabled
        version = enabled ? Self.currentVersion : nil
    }
}

struct CategoryDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var name: String
    var color: String
    var position: Int
}

struct TaskDTO: Codable, Equatable, Identifiable {
    struct Origin: Codable, Equatable {
        var kind: String?
        var label: String?
        var excerpt: String?
        var url: String?
    }

    struct Question: Codable, Equatable {
        var id: UUID?
        var question: String?
        var options: [String]?
        var position: Int?
    }

    struct LegacyPhase: Codable, Equatable {
        let id: UUID?
        let skipped: Bool?
    }

    var id: UUID
    var categoryId: UUID?
    var title: String
    var goal: String
    var dueAt: Date?
    /// 本人が決めた、始める時刻。
    var plannedAt: Date?
    var load: String
    var status: String
    var source: String
    var origin: Origin?
    var createdAt: Date
    var completedAt: Date?
    var decomposeFailed: Bool?
    var fmTaskNodes: [TaskNode]?
    var fmTaskQuestions: [Question]?
    var fmTaskPhases: [LegacyPhase]?
    var kind: String?
    var quantity: Int?
    /// どの行動にも付いていない下準備。
    var preparation: Preparation?
    var brief: TaskBrief?
}

struct MeResponse: Codable {
    var profile: ProfileDTO
    var categories: [CategoryDTO]
}

struct TasksResponse: Codable {
    var categories: [CategoryDTO]
    var tasks: [TaskDTO]
}

struct MetricSources: Codable, Equatable {
    var sleep = "apple"
    var hrv = "apple"
    var restingHeartRate = "apple"

    private enum WireKeys: String, CodingKey {
        case sleep, hrv
        case restingHeartRate = "resting_heart_rate"
    }

    private enum ReadKeys: String, CodingKey {
        case sleep, hrv, restingHeartRate
    }

    init() {}

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: ReadKeys.self)
        sleep = try container.decodeIfPresent(String.self, forKey: .sleep) ?? "apple"
        hrv = try container.decodeIfPresent(String.self, forKey: .hrv) ?? "apple"
        restingHeartRate = try container.decodeIfPresent(String.self, forKey: .restingHeartRate) ?? "apple"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: WireKeys.self)
        try container.encode(sleep, forKey: .sleep)
        try container.encode(hrv, forKey: .hrv)
        try container.encode(restingHeartRate, forKey: .restingHeartRate)
    }
}

struct ProfilePatch: Encodable {
    struct NewCategory: Encodable {
        var name: String
        var color: String
    }

    var displayName: String?
    var lifeContext: String?
    var bedtimeMinutes: Int?
    var wakeMinutes: Int?
    var morningCallMinutes: Int??
    var morningCallAuto: Bool?
    var eveningCallMinutes: Int??
    var eveningCallAuto: Bool?
    var ringForCalls: Bool?
    var metricSources: MetricSources?
    var onboarded: Bool?
    var categories: [NewCategory]?
    var aiConsent: AIConsent?

    enum CodingKeys: String, CodingKey {
        case displayName, lifeContext, bedtimeMinutes, wakeMinutes, morningCallMinutes, morningCallAuto, eveningCallMinutes, eveningCallAuto
        case ringForCalls, metricSources, onboarded, categories, aiConsent
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(displayName, forKey: .displayName)
        try container.encodeIfPresent(lifeContext, forKey: .lifeContext)
        try container.encodeIfPresent(bedtimeMinutes, forKey: .bedtimeMinutes)
        try container.encodeIfPresent(wakeMinutes, forKey: .wakeMinutes)
        if let value = morningCallMinutes { try container.encode(value, forKey: .morningCallMinutes) }
        try container.encodeIfPresent(morningCallAuto, forKey: .morningCallAuto)
        if let value = eveningCallMinutes { try container.encode(value, forKey: .eveningCallMinutes) }
        try container.encodeIfPresent(eveningCallAuto, forKey: .eveningCallAuto)
        try container.encodeIfPresent(ringForCalls, forKey: .ringForCalls)
        try container.encodeIfPresent(metricSources, forKey: .metricSources)
        try container.encodeIfPresent(onboarded, forKey: .onboarded)
        try container.encodeIfPresent(categories, forKey: .categories)
        try container.encodeIfPresent(aiConsent, forKey: .aiConsent)
    }
}

struct NewTaskInput: Codable {
    var title: String
    var categoryId: UUID?
    var dueAt: Date?
    var plannedAt: Date?
    var status = "open"
    var source = "manual"
    var goal: String?
    var externalId: String?
    var kind: String?
    var quantity: Int?
}

struct TaskPatch: Codable {
    var title: String?
    var categoryId: UUID?
    var dueAt: Date??
    var plannedAt: Date??
    var status: String?

    static func deadline(_ value: Date?) -> Self { TaskPatch(dueAt: .some(value)) }
    static func start(_ value: Date?) -> Self { TaskPatch(plannedAt: .some(value)) }
}

extension TaskPatch {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        title = try fields.decodeIfPresent(String.self, forKey: .title)
        categoryId = try fields.decodeIfPresent(UUID.self, forKey: .categoryId)
        if fields.contains(.dueAt) { dueAt = .some(try fields.decodeIfPresent(Date.self, forKey: .dueAt)) }
        if fields.contains(.plannedAt) { plannedAt = .some(try fields.decodeIfPresent(Date.self, forKey: .plannedAt)) }
        status = try fields.decodeIfPresent(String.self, forKey: .status)
    }
}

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

struct ConditionDayDTO: Codable, Equatable {
    var day: String
    var score: Int
    var level: String
    var sleepScore: Int?
    var recoveryScore: Int?
    var scheduleScore: Int?
    var sleepBand: AxisBand?
    var recoveryBand: AxisBand?
    var scheduleBand: AxisBand?
}

struct ConditionDaysResponse: Codable {
    var days: [ConditionDayDTO]
}

/// `PUT /v1/condition/:day` の本文。点数と段階だけで、睡眠時間・心拍・HRV などの値は入れない。
struct ConditionInput: Encodable, Equatable {
    var score: Int
    var level: String
    var sleepScore: Int?
    var recoveryScore: Int?
    var scheduleScore: Int?
    var sleepBand: AxisBand?
    var recoveryBand: AxisBand?
    var scheduleBand: AxisBand?

    init?(_ estimate: ConditionEstimate) {
        guard let score = estimate.score, let level = estimate.level else { return nil }
        self.score = score
        self.level = level
        sleepScore = estimate.sleep.score
        recoveryScore = estimate.recovery.score
        scheduleScore = estimate.schedule.score
        sleepBand = estimate.sleep.band
        recoveryBand = estimate.recovery.band
        scheduleBand = estimate.schedule.band
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(score, forKey: .score)
        try container.encode(level, forKey: .level)
        try container.encode(sleepScore, forKey: .sleepScore)
        try container.encode(recoveryScore, forKey: .recoveryScore)
        try container.encode(scheduleScore, forKey: .scheduleScore)
        try container.encode(sleepBand, forKey: .sleepBand)
        try container.encode(recoveryBand, forKey: .recoveryBand)
        try container.encode(scheduleBand, forKey: .scheduleBand)
    }

    enum CodingKeys: String, CodingKey {
        case score, level, sleepScore, recoveryScore, scheduleScore, sleepBand, recoveryBand, scheduleBand
    }
}

extension APIClient {
    func registerCapture(_ id: UUID, transcript: String, recordedOn: String? = nil) async throws -> [TaskDTO] {
        struct Input: Encodable {
            let transcript: String
            let captureId: UUID
            let recordedOn: String?
        }
        struct Response: Decodable { let createdTasks: [TaskDTO] }
        let input = Input(transcript: transcript, captureId: id, recordedOn: recordedOn)
        let response: Response = try await send("POST", "/v1/capture/extract", input)
        return response.createdTasks
    }
}

struct OuraStatus: Codable, Equatable {
    var connected: Bool
    var clientId: String
}

struct OuraNight: Codable, Equatable {
    var date: String
    var start: String
    var end: String
    var asleepMinutes: Int?
    var hrv: Double?
    var restingHeartRate: Double?
}

struct OuraSleepResponse: Codable {
    var nights: [OuraNight]
}

struct McpConnection: Codable, Equatable, Identifiable {
    var id: UUID
    var clientName: String
    var redirectHost: String
    var createdAt: Date
    var lastUsedAt: Date?
    var lastScheduleReadAt: Date?
    var canPrepare: Bool?
    var canQueuePreparation: Bool?
    var canIntroduce: Bool? = nil
}

struct McpConnectionsResponse: Codable {
    var serverUrl: String
    var connections: [McpConnection]
}

struct McpPairing: Codable, Equatable {
    var code: String
    var expiresAt: Date
}
