import Foundation

/// iPhone と Apple Watch のあいだでやり取りする中身。WatchConnectivity の辞書に JSON で載せる。
struct WatchCallState: Codable, Equatable {
    enum Phase: String, Codable {
        case idle, connecting, talking, wrappingUp, review, failed
    }

    var phase: Phase = .idle
    var aiTalking = false
    var micOn = true
    var caught: [String] = []
    var itemCount = 0
    var requiresPhoneReview: Bool?
}

struct WatchCandidate: Codable, Equatable, Identifiable {
    var id: UUID
    var title: String
}

enum WatchMessage: Codable, Equatable {
    case requestState
    case state(nowTask: String?, call: WatchCallState)
    case startCall, endCall, toggleMic, applyCall, closeCall
    case candidates([WatchCandidate])
    case captureResult(WatchCaptureReply)
    case keepCandidates(kept: [UUID], dropped: [UUID])

    static let key = "message"
    static let captureKey = "capture"

    var dictionary: [String: Any] {
        (try? JSONEncoder().encode(self)).map { [Self.key: $0] } ?? [:]
    }

    init?(_ dictionary: [String: Any]) {
        guard let data = dictionary[Self.key] as? Data, let message = try? JSONDecoder().decode(WatchMessage.self, from: data) else { return nil }
        self = message
    }
}
