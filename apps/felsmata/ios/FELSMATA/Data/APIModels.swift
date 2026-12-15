import Foundation

// felsmata-api（backend/api）とやり取りする形。サーバーの行は snake_case、それ以外は camelCase で届く。

struct ProfileDTO: Codable, Equatable {
    var userId: UUID
    var displayName: String
    var lifeContext: String
    var bedtimeMinutes: Int
    var wakeMinutes: Int
    var morningCallMinutes: Int?
    var eveningCallMinutes: Int?
    var metricSources: MetricSources
    var onboardedAt: String?
    var aiConsentVersion: String?
    var aiConsentAt: String?

    var allowsAdditionalAI: Bool {
        aiConsentVersion == AIConsent.currentVersion && aiConsentAt.flatMap(Timestamp.parse) != nil
    }
}

struct AIConsent: Codable {
    static let currentVersion = "ai-v1"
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

struct StepDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var taskId: UUID
    var title: String
    var minutes: Int
    var position: Int
    var doneAt: String?
    var phaseId: UUID?
}

struct TaskDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var categoryId: UUID?
    var title: String
    var goal: String
    var dueAt: Date?
    /// 通話で合意した、始める時刻。
    var plannedAt: Date?
    var load: String
    var status: String
    var source: String
    var createdAt: Date
    var completedAt: Date?
    var decomposeFailed: Bool?
    var fmTaskSteps: [StepDTO]
    var minutes: Int?
    var kind: String?
    var quantity: Int?
    var estimateMinutes: Int?
    var estimateSource: String?
    var fmTaskPhases: [PhaseDTO]?
}

/// 類型つきのタスクの工程。分数は本人の重みを掛けたあとの値。
struct PhaseDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var taskId: UUID
    var phaseKey: String
    var title: String
    var todo: String
    var minutes: Int
    var baseMinutes: Int
    var load: String
    var position: Int
    var skipped: Bool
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
    var eveningCallMinutes: Int??
    var metricSources: MetricSources?
    var onboarded: Bool?
    var categories: [NewCategory]?
    var aiConsent: AIConsent?

    enum CodingKeys: String, CodingKey {
        case displayName, lifeContext, bedtimeMinutes, wakeMinutes, morningCallMinutes, eveningCallMinutes
        case metricSources, onboarded, categories, aiConsent
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(displayName, forKey: .displayName)
        try container.encodeIfPresent(lifeContext, forKey: .lifeContext)
        try container.encodeIfPresent(bedtimeMinutes, forKey: .bedtimeMinutes)
        try container.encodeIfPresent(wakeMinutes, forKey: .wakeMinutes)
        if let value = morningCallMinutes { try container.encode(value, forKey: .morningCallMinutes) }
        if let value = eveningCallMinutes { try container.encode(value, forKey: .eveningCallMinutes) }
        try container.encodeIfPresent(metricSources, forKey: .metricSources)
        try container.encodeIfPresent(onboarded, forKey: .onboarded)
        try container.encodeIfPresent(categories, forKey: .categories)
        try container.encodeIfPresent(aiConsent, forKey: .aiConsent)
    }
}

struct NewTaskInput: Encodable {
    var title: String
    var categoryId: UUID?
    var dueAt: Date?
    var plannedAt: Date?
    var minutes = 25
    var status = "open"
    var source = "manual"
    var goal = ""
    var externalId: String?
    /// 10類型のどれか、または "auto"。nil なら送らず、これまで通りの追加になる。
    var kind: String?
    var quantity: Int?
}

struct TaskPatch: Encodable {
    var title: String?
    var categoryId: UUID?
    var dueAt: Date?
    var status: String?
}

struct BusyInterval: Codable, Equatable {
    var start: Date
    var end: Date
    var title: String
    var noTaskOnly: Bool?
}

struct SleepNight: Codable, Equatable {
    var date: String
    var start: Date
    var end: Date
    var asleepMinutes: Int?
}

struct PlanBlock: Codable, Equatable {
    var kind: String
    var start: Double
    var end: Double
    var taskId: UUID?
    var stepId: UUID?
    var title: String

    var startDate: Date { Date(timeIntervalSince1970: start / 1000) }
    var endDate: Date { Date(timeIntervalSince1970: end / 1000) }
}

struct DayPlanDTO: Codable, Equatable {
    var date: String
    var level: String
    var blocks: [PlanBlock]
    var events: [BusyInterval]
    var windDownAt: Date
    var bedtimeAt: Date
    var sleepDebtMinutes: Int
    var reasonKey: String?
    var pacing: PacingDTO?
    var spread: [SpreadDTO]?
}

struct PacingDTO: Codable, Equatable {
    var eased: Bool
    var maxFocusBlocks: Int
    var breakMinutes: Int
    var longBreakMinutes: Int
    var longBreakEvery: Int
}

struct SpreadDayDTO: Codable, Equatable {
    var date: String
    var minutes: Int
}

struct SpreadDTO: Codable, Equatable {
    var taskId: UUID
    var dueAt: Date?
    var remainingMinutes: Int
    var days: [SpreadDayDTO]
    var unplacedMinutes: Int
    var horizonComplete: Bool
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

/// 通話のあとに本人が確かめて反映した記憶。サーバーに置き、次の通話とタスクの分け方に使う。
struct MemoryDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var kind: String
    var body: String
    var expiresAt: Date?
}

struct MemoriesResponse: Codable {
    var memories: [MemoryDTO]
}

extension APIClient {
    func registerCapture(_ id: UUID, transcript: String) async throws -> [TaskDTO] {
        struct Input: Encodable { let transcript: String; let captureId: UUID }
        struct Response: Decodable { let createdTasks: [TaskDTO] }
        let response: Response = try await send("POST", "/v1/capture/extract", Input(transcript: transcript, captureId: id))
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
}

struct McpConnectionsResponse: Codable {
    var serverUrl: String
    var connections: [McpConnection]
}

struct McpPairing: Codable, Equatable {
    var code: String
    var expiresAt: Date
}
