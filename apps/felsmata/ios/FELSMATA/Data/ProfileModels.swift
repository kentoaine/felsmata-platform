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
        aiConsentVersion == AIConsent.currentVersion && consentedAt != nil
    }

    /// 以前の版には同意していて、いまの版で増えた渡すものを、まだ確かめていない。
    var hasOutdatedAIConsent: Bool {
        aiConsentVersion != nil && aiConsentVersion != AIConsent.currentVersion && consentedAt != nil
    }

    private var consentedAt: Date? { aiConsentAt.flatMap(Timestamp.parse) }
}

struct AIConsent: Codable {
    static let currentVersion = "ai-v3"
    let enabled: Bool
    let version: String?

    init(enabled: Bool) {
        self.enabled = enabled
        version = enabled ? Self.currentVersion : nil
    }
}

struct MeResponse: Codable {
    var profile: ProfileDTO
    var categories: [CategoryDTO]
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
