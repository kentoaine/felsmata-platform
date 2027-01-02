import Foundation

enum CallKind: String, Codable {
    case morning, evening, checkin, nudge, manual
    /// 用件の候補を、本人と確かめる通話。
    case intake
}

/// `POST /v1/calls` の本文。計画の入力（`DayInput`）と同じ項目に、通話の種類と端末の記憶、本人の背景、予定の題名を足す。
struct CallStartInput: Encodable {
    var kind: CallKind
    var day: DayInput
    var localMemories: [String]
    var personalFacts: [CallFact] = []
    var eventTitles: [CallEventTitle] = []
    var invitation: CallInvitation?

    private enum CodingKeys: String, CodingKey {
        case kind, localMemories, personalFacts, eventTitles, supportsCallBrain, supportsTaskDecisions, shortCallKind, actionId, taskId
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(kind, forKey: .kind)
        try container.encode(true, forKey: .supportsCallBrain)
        // 確認画面が候補の採否を出せる端末だけに、サーバーは候補を確かめる通話をさせる。
        try container.encode(true, forKey: .supportsTaskDecisions)
        if let invitation, invitation.shortCall != .unknown {
            try container.encodeIfPresent(invitation.shortCall, forKey: .shortCallKind)
            try container.encodeIfPresent(invitation.actionID, forKey: .actionId)
            try container.encodeIfPresent(invitation.taskID, forKey: .taskId)
        }
        try container.encode(localMemories, forKey: .localMemories)
        if !personalFacts.isEmpty { try container.encode(personalFacts, forKey: .personalFacts) }
        if !eventTitles.isEmpty { try container.encode(eventTitles, forKey: .eventTitles) }
        try day.encode(to: encoder)
    }
}

struct CallStartResponse: Decodable {
    var callId: UUID
    var conversationToken: String
    var variables: [String: String]
    var slotContext: CallSlotContext?
    var shortCallKind: String?
    var callBrainToken: String?

    var voiceVariables: [String: String] {
        variables.filter { name, value in
            if name == "call_token" || name == "callBrainToken" { return false }
            guard let callBrainToken, !callBrainToken.isEmpty else { return true }
            return !value.contains(callBrainToken)
        }
    }
}

struct NotedItem: Codable, Equatable {
    var group: String
    var title: String
    /// キャラクターが拾った締切と始める時刻（「2026-12-15」「2026-12-12 19:00」）。日付への直しは backend が本人のタイムゾーンで行う。
    var dueAt: String?
    var startAt: String?
    var candidateId: UUID?
}

struct CallFinishInput: Encodable {
    var conversationId: String?
    var noted: [NotedItem]
    var transcript: String
    var callBrainToken: String?
    let supportsLocalPlans = true
    let supportsPlacementRules = true
    let supportsOneOffPlans = true
}

struct OneOffPlanDTO: Codable, Equatable {
    var endAt: String?
}

extension OneOffPlanDTO {
    private enum CodingKeys: String, CodingKey { case endAt }

    func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: CodingKeys.self)
        try fields.encode(endAt, forKey: .endAt)
    }

    init(from decoder: Decoder) throws {
        do {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            endAt = try fields.decode(String?.self, forKey: .endAt)
        } catch {
            endAt = ""
        }
    }
}

struct CallDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var kind: String
    var startedAt: Date
    var endedAt: Date?
    var summary: String
}

struct CallItemDetail: Codable, Equatable {
    var candidateId: UUID?
    var minutes: Int?
    var actionCount: Int?
    var dueAt: String?
    var invalidDue: Bool?
    var startAt: String?
    var taskId: UUID?
    var category: String?
    var goal: String?
    var taskTitle: String?
    var lasting: Bool?
    var kind: String?
    var quantity: Int?
    var weight: WeightChangeDTO?
    var callRule: CallRuleDTO?
    var placementRule: PlacementRuleDTO?
    var oneOff: OneOffPlanDTO?
    var restMinutes: Int?
    var memoryChange: MemoryChangeDTO?
    var memoryInfo: MemoryInfoDTO?
    var actionProgress: CallActionProgressDTO?
    var needsConfirmation: Bool?
    var intake: CallIntake?
    var outline: CallOutlineDTO?
    var project: String?
    /// 本人が「締切は無い」と答えた項目だけが真で持つ。
    var noDeadline: Bool?
}

struct CallActionProgressDTO: Codable, Equatable {
    let actionId: UUID
    let actionTitle: String
    let previous: Int
    let percent: Int
    var pauseOn: String?
}

struct MemoryChangeDTO: Codable, Equatable {
    enum Action: String, Codable { case add, update, remove }
    var action: Action
    var id: UUID?
    var before: String?
    var contextKind: String?
    var context: MemoryContextDTO?

    var isValid: Bool {
        switch action {
        case .add: id == nil && before == nil
        case .update, .remove:
            id != nil && before.map { $0.utf16.count <= 400 && !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } == true
        }
    }
}

/// 通話で本人が決めた「進め方」の変更。倍率と省略は反映後の値で届く。
struct WeightChangeDTO: Codable, Equatable {
    var kind: String
    var phaseKey: String
    var change: String
    var multiplier: Double
    var skip: Bool
}

struct CallItemDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var callId: UUID
    var itemGroup: String
    var title: String
    var detail: CallItemDetail
    var accepted: Bool?
}

struct CallFinishResponse: Codable {
    var call: CallDTO
    var items: [CallItemDTO]
    var quietPlanDate: String?
    var degraded: Bool?
    var degradedReason: String?
}

extension CallFinishResponse {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        call = try fields.decode(CallDTO.self, forKey: .call)
        items = try fields.decodeReadable(forKey: .items, required: true)
        quietPlanDate = try fields.decodeIfPresent(String.self, forKey: .quietPlanDate)
        degraded = try fields.decodeIfPresent(Bool.self, forKey: .degraded)
        degradedReason = try fields.decodeIfPresent(String.self, forKey: .degradedReason)
    }
}

struct CallApplyResponse: Decodable {
    let applied: Int
    let decomposeFailed: [String]?
    /// 通話で受け入れた前提と、端末に置く時間帯。
    var contextId: UUID?
    var structured: ContextItemDTO.Structured?
}

extension APIClient {
    private static let reviewQuery = [
        "supportsMemoryChanges", "supportsMissedCalls", "supportsEveningShifts", "supportsDayAnswers", "supportsActionProgress",
        "supportsTaskDecisions",
    ].map { "\($0)=true" }.joined(separator: "&")

    func finishCall(_ callID: UUID, input: CallFinishInput, timeout: TimeInterval) async throws -> CallFinishResponse {
        try await send("POST", "/v1/calls/\(callID.uuidString)/finish?\(Self.reviewQuery)", input, timeout: timeout)
    }

    func pendingCalls() async throws -> PendingReviewsResponse {
        try await get("/v1/calls/pending?\(Self.reviewQuery)")
    }

    func applyCall(_ callID: UUID, accepting ids: [UUID], timeout: TimeInterval = 30) async throws -> CallApplyResponse {
        try await send("POST", "/v1/calls/\(callID.uuidString)/apply?\(Self.reviewQuery)", ["acceptedIds": ids], timeout: timeout)
    }
}

struct CallsResponse: Codable {
    var calls: [CallDTO]
}

/// 確認画面を閉じた・アプリが落ちたなどで、まだ確かめていない通話の項目。
struct PendingReview: Codable, Equatable {
    var call: CallDTO
    var items: [CallItemDTO]
}

extension PendingReview {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        call = try fields.decode(CallDTO.self, forKey: .call)
        items = try fields.decodeReadable(forKey: .items, required: true)
    }
}

struct PendingReviewsResponse: Codable {
    var calls: [PendingReview]
}

extension PendingReviewsResponse {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        calls = try fields.decodeReadable(forKey: .calls, required: true)
    }
}
