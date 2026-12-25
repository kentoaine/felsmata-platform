import Foundation

struct WatchCaptureAccount: Codable {
    let owner: UUID
    let generation: UUID
    var automaticSince: Date?
    var closed: [UUID: Date] = [:]

    init(owner: UUID) {
        self.owner = owner
        generation = UUID()
    }

    static func load(from url: URL) -> Self? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        if let account = try? JSONDecoder().decode(Self.self, from: data) { return account }
        guard let legacyOwner = try? JSONDecoder().decode(UUID.self, from: data) else { return nil }
        return Self(owner: legacyOwner)
    }
}

struct CaptureNotice: Identifiable {
    let id: UUID
    let finishedAt: Date
    let text: String
    let canRetry: Bool
    let detail: CaptureFailureDetail?
    let isDeferred: Bool
    let needsReview: Bool
}

struct CaptureReview: Identifiable, Equatable {
    let id: UUID
    let owner: UUID
    let generation: UUID
    let attempt: Int
    let text: String
    let recordedOn: String
    let expiresAt: Date
}

struct CaptureEntry: Codable, Identifiable {
    let id: UUID
    let finishedAt: Date
    let receivedAt: Date?
    let owner: UUID?
    let start: WatchCaptureStart?
    var attempt = 0
    var outcome: CaptureOutcome?
    var detail: CaptureFailureDetail?
    var deferred: Bool?
    var savedTranscript: String?
    var needsReply = false

    var recordedOn: String { Timestamp.day(finishedAt, calendar: Timestamp.planCalendar) }
    var retainedSince: Date { receivedAt ?? finishedAt }
    var expiresAt: Date { retainedSince.addingTimeInterval(WatchCaptureMetadata.retentionInterval) }
    var hasSavedTranscript: Bool { savedTranscript?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false }

    var reference: WatchCaptureReference? {
        start.map { WatchCaptureReference(id: id, generation: $0.generation) }
    }

    func isExpired(at now: Date) -> Bool {
        now >= expiresAt
    }

    func belongs(to account: WatchCaptureAccount) -> Bool {
        guard let start else { return false }
        return account.owner == owner && account.generation == start.generation
            && start.startedAt <= finishedAt && finishedAt <= retainedSince && account.closed[id] == nil
    }

    var isQueuedSuccess: Bool {
        guard case .success = outcome else { return false }
        return !needsReply
    }

    mutating func finish(with result: CaptureOutcome, detail: CaptureFailureDetail? = nil) {
        attempt = max(1, attempt)
        outcome = result
        self.detail = result.isRetryable ? detail : nil
        deferred = false
        if !result.isRetryable { savedTranscript = nil }
        needsReply = true
    }

    func recoveringInterruptedAttempt() -> Self? {
        guard outcome == nil, deferred != true else { return nil }
        var recovered = self
        recovered.finish(with: .apiFailed)
        return recovered
    }
}
