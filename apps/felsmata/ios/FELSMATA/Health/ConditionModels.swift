import Foundation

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
