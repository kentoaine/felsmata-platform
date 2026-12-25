import Foundation

/// サーバーが着信を鳴らそうとした結果と、次に鳴らす予定（予定を避けてずらした後の朝・夜を含む）。`GET /v1/calls/ring-status` の応答。
struct RingStatus: Codable, Equatable {
    enum Outcome: String, Codable {
        case sent, failed, skipped
        case noDevice = "no_device"
    }

    enum Decision: String, Codable {
        case ring, notify, skip

        var label: String {
            switch self {
            case .ring: "電話"
            case .notify: "通知"
            case .skip: "見送り"
            }
        }
    }

    enum DecisionSource: String, Codable {
        case jev
        case fallback = "default"
    }

    struct Planned: Codable, Equatable {
        var at: Date
        var kind: CallKind
        var test: Bool
    }

    struct Record: Codable, Equatable {
        var at: Date
        var kind: CallKind
        var test: Bool
        var outcome: Outcome
        var status: Int?
        var reason: String?
        var decision: Decision?
        var decisionSource: DecisionSource?

        var decisionLabel: String? {
            guard let decision, let decisionSource else { return nil }
            return "\(decision.label)・\(decisionSource == .jev ? "Jev" : "既定")"
        }
    }

    var device: Bool
    var deviceRegisteredAt: Date?
    var deviceEnvironment: String?
    var next: Planned?
    var morning: Date?
    var evening: Date?
    var last: Record?
    var rings: [Record]?

    static let clock: (Date) -> String = { $0.formatted(date: .omitted, time: .shortened) }

    func serverRegistrationNote(clock: (Date) -> String = RingStatus.clock) -> String? {
        deviceRegisteredAt.map { at in
            let environment = deviceEnvironment.map { "（\($0)）" } ?? ""
            return "サーバーの登録 \(clock(at))\(environment)"
        }
    }

    func nextNote(clock: (Date) -> String = RingStatus.clock) -> String? {
        guard let next, next.at != morning, next.at != evening else { return nil }
        return "次 \(clock(next.at))"
    }

    func anchorNote(clock: (Date) -> String = RingStatus.clock) -> String? {
        let parts = [morning.map { "朝 \(clock($0))" }, evening.map { "夜 \(clock($0))" }].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: "  ")
    }

    /// 直近の結果を一行で。失敗は APNs のステータスと理由コードをそのまま見せる。
    func lastNote(clock: (Date) -> String = RingStatus.clock) -> String? {
        guard let last else { return nil }
        let prefix = [clock(last.at), last.decisionLabel].compactMap { $0 }.joined(separator: " ")
        switch last.outcome {
        case .sent:
            return "\(prefix) 送信済み"
        case .skipped:
            return last.decisionLabel == nil ? "\(prefix) 見送り" : prefix
        case .noDevice:
            return "\(prefix) このiPhoneが未登録"
        case .failed:
            let detail = [last.status.flatMap { $0 == 0 ? nil : String($0) }, last.reason].compactMap { $0 }.joined(separator: " ")
            return "\(prefix) 送信失敗（\(detail)）"
        }
    }

    func previousDecisionNote(clock: (Date) -> String = RingStatus.clock) -> String? {
        guard last?.decisionLabel == nil, let record = rings?.first(where: { $0.decisionLabel != nil }),
              let label = record.decisionLabel else { return nil }
        return "\(clock(record.at)) \(label)"
    }
}

struct RingTestInput: Encodable {
    var afterSeconds: Int
}

struct PushDeviceInput: Encodable {
    var token: String
    var environment: PushEnvironment
    var deviceId: UUID?
}

enum PushRegistration: Equatable {
    case unregistered
    case registered(token: String, at: Date)
    case failed(reason: String)
    case unregisterFailed(reason: String)

    private static let renewalInterval: TimeInterval = 12 * 3600

    func shouldSend(token: String?, hasStore: Bool, serverDevice: Bool? = nil, now: Date = .now) -> Bool {
        guard let token, !token.isEmpty, hasStore else { return false }
        switch self {
        case .unregistered, .failed, .unregisterFailed:
            return true
        case .registered(let previous, let at):
            return token != previous || serverDevice == false || now.timeIntervalSince(at) >= Self.renewalInterval
        }
    }

    func note(clock: (Date) -> String = RingStatus.clock) -> String {
        switch self {
        case .unregistered: "このiPhoneは未登録"
        case .registered(_, let at): "このiPhoneの登録 \(clock(at)) 済み"
        case .failed(let reason): "このiPhoneの登録に失敗（\(reason)）"
        case .unregisterFailed(let reason): "このiPhoneの登録の解除に失敗（\(reason)）"
        }
    }
}
