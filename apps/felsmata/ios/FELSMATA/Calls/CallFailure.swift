import CallKit
import ElevenLabs
import Foundation

enum CallStartStage: String {
    case microphone, callKit = "callkit", api, voice
}

enum CallFailure: Error, Equatable {
    enum ServerCode: String {
        case forbidden, conflict
        case anonymousNotAllowed = "anonymous_not_allowed"
        case databaseUnauthorized = "database_unauthorized"
        case databaseError = "database_error"
        case voiceServiceError = "voice_service_error"
        case unexpectedData = "unexpected_data"
        case internalError = "internal_error"
    }

    case micDenied
    case callKit(transactionCode: Int?)
    case callKitAudio(status: Int)
    case callKitInterrupted
    case callKitTimeout
    case signedOut(response: APIClient.UnauthorizedResponse?)
    case api(status: Int, code: ServerCode?)
    case offline
    case voiceConnect
    case voiceTimeout
    case unknown

    static func classify(_ error: Error, at stage: CallStartStage) -> Self {
        switch stage {
        case .microphone:
            return error as? Self == .micDenied ? .micDenied : .unknown
        case .callKit:
            if let startError = error as? OutgoingCallStarts.StartError {
                switch startError {
                case .interrupted: return .callKitInterrupted
                case .timedOut: return .callKitTimeout
                }
            }
            let nsError = error as NSError
            switch nsError.domain {
            case CXErrorDomainRequestTransaction: return .callKit(transactionCode: nsError.code)
            case NSOSStatusErrorDomain: return .callKitAudio(status: nsError.code)
            default: return .callKit(transactionCode: nil)
            }
        case .api:
            switch error {
            case APIClient.Failure.signedOut(let response): return .signedOut(response: response)
            case APIClient.Failure.server(let status, let code):
                return .api(status: status, code: ServerCode(rawValue: code))
            case APIClient.Failure.offline, is URLError: return .offline
            default: return .unknown
            }
        case .voice:
            return error as? ConversationError == .agentTimeout ? .voiceTimeout : .voiceConnect
        }
    }

    var kindCode: String {
        switch self {
        case .micDenied: "mic_denied"
        case .callKit: "callkit"
        case .callKitAudio: "callkit_audio"
        case .callKitInterrupted: "callkit_interrupted"
        case .callKitTimeout: "callkit_timeout"
        case .signedOut: "signed_out"
        case .api(let status, _): "api_\(status)"
        case .offline: "offline"
        case .voiceConnect: "voice_connect"
        case .voiceTimeout: "voice_timeout"
        case .unknown: "unknown"
        }
    }

    var diagnosticCode: String {
        switch self {
        case .callKit(let code?), .callKitAudio(let code): "\(kindCode) \(code)"
        case .api(_, let code?): "\(kindCode) \(code.rawValue)"
        default: kindCode
        }
    }

    var httpStatus: Int? {
        switch self {
        case .signedOut(.some): 401
        case .api(let status, _): status
        default: nil
        }
    }

    var serverCode: String? {
        switch self {
        case .signedOut(let response?) where response != .unspecified: response.rawValue
        case .api(_, let code): code?.rawValue
        default: nil
        }
    }

    var userMessage: String? {
        switch self {
        case .micDenied: "設定でマイクを許可してください"
        case .offline: "通信できませんでした"
        default: nil
        }
    }
}
