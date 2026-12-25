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
    case captureSync(WatchCaptureReference)
    case sendCapture(WatchCaptureReference)
    case captureReceived(WatchCaptureReference)
    case captureUpdated(WatchCaptureReference)
    case captureResult(WatchCaptureReply)
    case reviewCapture(WatchCaptureReference)
    case keepCandidates(capture: WatchCaptureReference, dropped: [UUID])
    case selectionAccepted(WatchCaptureReference)

    static let key = "message"
    static let captureKey = "capture"

    var captureGeneration: UUID? {
        switch self {
        case .captureSync(let reference), .sendCapture(let reference), .captureReceived(let reference),
             .captureUpdated(let reference), .reviewCapture(let reference), .keepCandidates(let reference, _),
             .selectionAccepted(let reference):
            reference.generation
        case .captureResult(let reply): reply.generation
        default: nil
        }
    }

    var backgroundNotice: WatchMessage? {
        switch self {
        case .captureResult(let reply):
            guard let generation = reply.generation else { return nil }
            if case .success = reply.outcome {
                return .captureUpdated(WatchCaptureReference(id: reply.id, generation: generation))
            }
            return self
        case .sendCapture, .captureReceived, .reviewCapture: return self
        default: return nil
        }
    }

    var dictionary: [String: Any] {
        (try? JSONEncoder().encode(self)).map { [Self.key: $0] } ?? [:]
    }

    init?(_ dictionary: [String: Any]) {
        guard let data = dictionary[Self.key] as? Data, let message = try? JSONDecoder().decode(WatchMessage.self, from: data) else { return nil }
        self = message
    }
}
