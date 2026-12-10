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
}

struct PrepLinkDTO: Codable, Equatable {
    var title: String
    var url: String
}

/// 外部 AI が返した下ごしらえ。中身は信頼しない入力なので、画面では素の文字とリンクとしてだけ出す。
struct PrepDTO: Codable, Equatable {
    var id: UUID?
    var status: String
    var startsAt: Date?
    var stepTitle: String?
    var result: String?
    var resultLinks: [PrepLinkDTO]?
    var resultNextStep: String?
    var completedAt: Date?
}

struct TaskDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var categoryId: UUID?
    var title: String
    var goal: String
    var dueAt: Date?
    var load: String
    var status: String
    var source: String
    var createdAt: Date
    var completedAt: Date?
    var decomposeFailed: Bool?
    var fmTaskSteps: [StepDTO]
    var fmPrepRequests: [PrepDTO]?
    var minutes: Int?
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

    enum CodingKeys: String, CodingKey {
        case displayName, lifeContext, bedtimeMinutes, wakeMinutes, morningCallMinutes, eveningCallMinutes
        case metricSources, onboarded, categories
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
    }
}

struct NewTaskInput: Encodable {
    var title: String
    var categoryId: UUID?
    var dueAt: Date?
    var minutes = 25
    var status = "open"
    var source = "manual"
    var goal = ""
    var externalId: String?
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
}

struct SleepNight: Codable, Equatable {
    var date: String
    var start: Date
    var end: Date
    var asleepMinutes: Int?
}

struct DayInput: Encodable {
    var now: Date
    var events: [BusyInterval]
    var sleep: [SleepNight]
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

enum CallKind: String, Codable {
    case morning, evening, checkin, manual
}

struct CallStartInput: Encodable {
    var kind: CallKind
    var now: Date
    var events: [BusyInterval]
    var sleep: [SleepNight]
    var localMemories: [String]
}

struct CallStartResponse: Codable {
    var callId: UUID
    var conversationToken: String
    var variables: [String: String]
}

struct NotedItem: Codable, Equatable {
    var group: String
    var title: String
}

struct CallFinishInput: Encodable {
    var conversationId: String?
    var noted: [NotedItem]
    var transcript: String
}

struct CallDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var kind: String
    var startedAt: Date
    var endedAt: Date?
    var summary: String
}

struct CallItemDetail: Codable, Equatable {
    var minutes: Int?
    var dueAt: String?
    var startAt: String?
    var taskId: UUID?
    var category: String?
    var goal: String?
    var taskTitle: String?
    var lasting: Bool?
}

struct CallItemDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var callId: UUID
    var itemGroup: String
    var title: String
    var detail: CallItemDetail
}

struct CallFinishResponse: Codable {
    var call: CallDTO
    var items: [CallItemDTO]
    var degraded: Bool?
    var degradedReason: String?
}

struct CallsResponse: Codable {
    var calls: [CallDTO]
}

/// 確認画面を閉じた・アプリが落ちたなどで、まだ確かめていない通話の項目。
struct PendingReview: Codable, Equatable {
    var call: CallDTO
    var items: [CallItemDTO]
}

struct PendingReviewsResponse: Codable {
    var calls: [PendingReview]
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
