import Foundation
import OSLog

enum CaptureTranscript: Equatable {
    enum Failure: Equatable {
        case notDetermined
        case denied
        case onDeviceUnavailable
        case unavailable
        case empty
        case recognition(domain: String, code: Int)

        var detail: CaptureFailureDetail {
            switch self {
            case .notDetermined: .speechNotDetermined
            case .denied: .speechDenied
            case .onDeviceUnavailable: .speechOnDeviceUnavailable
            case .unavailable: .speechUnavailable
            case .empty: .speechEmpty
            case .recognition: .speechFailed
            }
        }

        var errorDomain: String {
            switch self {
            case .recognition(let domain, _): domain
            default: "capture_speech"
            }
        }

        var errorCode: Int {
            switch self {
            case .notDetermined: 1
            case .denied: 2
            case .onDeviceUnavailable: 3
            case .unavailable: 4
            case .empty: 5
            case .recognition(_, let code): code
            }
        }
    }

    case text(String)
    case failed(Failure)

    static func recognized(_ text: String?) -> Self {
        let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? .failed(.empty) : .text(trimmed)
    }
}

struct CaptureProcessResult: Equatable {
    let outcome: CaptureOutcome
    let detail: CaptureFailureDetail?
    let deferred: Bool
    let transcript: String?
}

enum WatchCaptureProcessor {
    static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "capture")

    static func logID(_ id: UUID) -> UInt32 {
        UInt32(id.uuidString.prefix(8), radix: 16) ?? 0
    }

    static func milliseconds(since start: ContinuousClock.Instant) -> Double {
        let parts = start.duration(to: .now).components
        return Double(parts.seconds) * 1_000 + Double(parts.attoseconds) / 1e15
    }

    @MainActor
    static func process(id: UUID, transcribe: () async -> CaptureTranscript,
                        register: (String) async throws -> [WatchCandidate]) async -> CaptureOutcome {
        let result = await processDetailed(id: id, savedTranscript: nil, onTranscribed: nil, transcribe: transcribe) { _, text in
            try await register(text)
        }
        return result.outcome
    }

    @MainActor
    static func processDetailed(
        id: UUID,
        savedTranscript: String? = nil,
        onTranscribed: ((String) -> Void)? = nil,
        mayRegister: () -> Bool = { true },
        transcribe: () async -> CaptureTranscript,
        registerChunk: (UUID, String) async throws -> [WatchCandidate]
    ) async -> CaptureProcessResult {
        let recording = logID(id)
        let text: String
        if let saved = savedTranscript?.trimmingCharacters(in: .whitespacesAndNewlines), !saved.isEmpty {
            log.info("transcription_reused recording=\(recording, privacy: .public) chars=\(saved.count, privacy: .public)")
            text = saved
        } else {
            let speechStart = ContinuousClock.now
            let transcript = await transcribe()
            guard !Task.isCancelled else {
                return CaptureProcessResult(outcome: .apiFailed, detail: nil, deferred: true, transcript: nil)
            }
            let speechMs = milliseconds(since: speechStart)
            switch transcript {
            case .failed(let reason):
                log.error("transcription_failed recording=\(recording, privacy: .public) ms=\(speechMs, privacy: .public) detail=\(reason.detail.rawValue, privacy: .public) domain=\(reason.errorDomain, privacy: .public) code=\(reason.errorCode, privacy: .public)")
                return CaptureProcessResult(outcome: .transcriptionFailed, detail: reason.detail, deferred: false, transcript: nil)
            case .text(let recognized):
                log.info("transcription_ok recording=\(recording, privacy: .public) ms=\(speechMs, privacy: .public) chars=\(recognized.count, privacy: .public)")
                onTranscribed?(recognized)
                text = recognized
            }
        }

        let chunks = CaptureChunking.split(text, baseID: id)
        guard !chunks.isEmpty else {
            return CaptureProcessResult(outcome: .transcriptionFailed, detail: .speechEmpty, deferred: false, transcript: nil)
        }

        let apiStart = ContinuousClock.now
        var combined: [WatchCandidate] = []
        var seen: Set<UUID> = []
        do {
            for chunk in chunks {
                guard !Task.isCancelled, mayRegister() else {
                    return CaptureProcessResult(outcome: .apiFailed, detail: nil, deferred: true, transcript: text)
                }
                let tasks = try await registerChunk(chunk.captureID, chunk.text)
                for task in tasks where seen.insert(task.id).inserted {
                    combined.append(task)
                }
            }
            let outcome = CaptureOutcome.registered(combined)
            let elapsed = milliseconds(since: apiStart)
            log.info("extract_inbox recording=\(recording, privacy: .public) ms=\(elapsed, privacy: .public) chunks=\(chunks.count, privacy: .public) result=\(outcome.logCode, privacy: .public) count=\(combined.count, privacy: .public)")
            return CaptureProcessResult(outcome: outcome, detail: nil, deferred: false, transcript: nil)
        } catch is CancellationError {
            return CaptureProcessResult(outcome: .apiFailed, detail: nil, deferred: true, transcript: text)
        } catch {
            if Task.isCancelled {
                return CaptureProcessResult(outcome: .apiFailed, detail: nil, deferred: true, transcript: text)
            }
            let elapsed = milliseconds(since: apiStart)
            let info = CaptureChunking.classifyAPIError(error)
            log.error("extract_failed recording=\(recording, privacy: .public) ms=\(elapsed, privacy: .public) detail=\(info.detail.rawValue, privacy: .public) status=\(info.status, privacy: .public)")
            return CaptureProcessResult(outcome: .apiFailed, detail: info.detail, deferred: false, transcript: text)
        }
    }
}
