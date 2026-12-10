import Foundation

/// サーバーが着信を鳴らそうとした結果と、次に鳴らす予定（予定を避けてずらした後の朝・夜を含む）。`GET /v1/calls/ring-status` の応答。
struct RingStatus: Codable, Equatable {
    enum Outcome: String, Codable {
        case sent, failed
        case noDevice = "no_device"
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
        switch last.outcome {
        case .sent:
            return "\(clock(last.at)) 送信済み"
        case .noDevice:
            return "\(clock(last.at)) このiPhoneが未登録"
        case .failed:
            let detail = [last.status.flatMap { $0 == 0 ? nil : String($0) }, last.reason].compactMap { $0 }.joined(separator: " ")
            return "\(clock(last.at)) 送信失敗（\(detail)）"
        }
    }
}

struct RingTestInput: Encodable {
    var afterSeconds: Int
}

struct VoipDeviceInput: Encodable {
    var token: String
    var environment: PushEnvironment
}

enum VoipRegistration: Equatable {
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
