import Foundation

enum ShortCall: String, Encodable {
    case beforeEvent = "before_event"
    case action
    case atRisk = "at_risk"
    case unknown

    var kind: CallKind {
        switch self {
        case .beforeEvent, .atRisk, .unknown: .checkin
        case .action: .nudge
        }
    }

    var heading: String {
        switch self {
        case .beforeEvent: "このあとの予定"
        case .action: "取りかかりの確認"
        case .atRisk: "締切の確認"
        case .unknown: "短い電話"
        }
    }
}

struct CallInvitation: Equatable {
    let callID: UUID?
    let kind: CallKind
    let shortCall: ShortCall?
    let actionID: UUID?
    let taskID: UUID?
    let expiresAt: String?
    /// サーバーが鳴らした着信か。本人が始めた相談は、時間で切らない。
    let rang: Bool

    init(_ payload: [AnyHashable: Any]) {
        func id(_ key: String) -> UUID? { (payload[key] as? String).flatMap(UUID.init(uuidString:)) }
        callID = id("callId")
        actionID = id("actionId")
        taskID = id("taskId")
        expiresAt = payload["expiresAt"] as? String
        rang = true
        let raw = payload["kind"] as? String
        if let explicit = payload["shortCallKind"], !(explicit is NSNull) {
            shortCall = (explicit as? String).flatMap(ShortCall.init(rawValue:)) ?? .unknown
            kind = shortCall?.kind ?? .checkin
        } else {
            switch raw {
            case "before_event": shortCall = .beforeEvent
            case "nudge": shortCall = .action
            default: shortCall = nil
            }
            kind = raw.flatMap(CallKind.init(rawValue:)) ?? .checkin
        }
    }

    /// 本人が通知から始める、取りかかりの相談。行動が分からないときは、サーバーが次の行動を選ぶ。
    init(startingAction action: UUID?, of task: UUID?) {
        callID = nil
        kind = .nudge
        shortCall = .action
        actionID = action
        taskID = task
        expiresAt = nil
        rang = false
    }
}

struct RingResponse: Encodable, Equatable {
    enum Response: String, Encodable { case answered, declined, missed }
    let callId: UUID
    let response: Response
}

extension Store {
    func sendRingResponse(_ reply: RingResponse) async {
        guard !schedulingStopped, callPrompts.intensity != nil else { return }
        do {
            try await loadProfileIfNeeded()
            guard sharesCallPlan else { return }
            try await api.send("POST", "/v1/calls/ring-response", reply)
        } catch {
            Self.logger.error("ring_response_failed")
        }
    }
}
