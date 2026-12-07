import Foundation
import OSLog

enum CaptureTranscript: Equatable {
    enum Failure: Int {
        case denied = 1, unsupported, empty, recognition
    }

    case text(String)
    case failed(Failure)

    static func recognized(_ text: String?) -> Self {
        let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? .failed(.empty) : .text(trimmed)
    }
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
        let recording = logID(id)
        let speechStart = ContinuousClock.now
        let transcript = await transcribe()
        guard !Task.isCancelled else { return .apiFailed }
        let speechMs = milliseconds(since: speechStart)
        switch transcript {
        case .failed(let reason):
            log.info("transcription recording=\(recording, privacy: .public) ms=\(speechMs, privacy: .public) result=\(reason.rawValue, privacy: .public)")
            return .transcriptionFailed
        case .text(let text):
            log.info("transcription recording=\(recording, privacy: .public) ms=\(speechMs, privacy: .public) result=0")
            let apiStart = ContinuousClock.now
            do {
                let tasks = try await register(text)
                let outcome = CaptureOutcome.registered(tasks)
                let elapsed = milliseconds(since: apiStart)
                log.info("extract_inbox recording=\(recording, privacy: .public) ms=\(elapsed, privacy: .public) result=\(outcome.logCode, privacy: .public) count=\(tasks.count, privacy: .public)")
                return outcome
            } catch {
                let elapsed = milliseconds(since: apiStart)
                log.info("extract_inbox recording=\(recording, privacy: .public) ms=\(elapsed, privacy: .public) result=\(CaptureOutcome.apiFailed.logCode, privacy: .public)")
                return .apiFailed
            }
        }
    }
}
