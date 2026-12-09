import Foundation

/// 通話まわりの操作。通話を始める・まとめをやり直す・確かめていない項目を出す・反映した記憶を見て消す。
extension Store {
    /// 通話の履歴を読み直し、まとめが済んでいないのに端末に記録が残っている通話と、まだ確かめていない項目を拾う。
    func refreshCalls(now: Date = .now) async {
        do {
            try database.removeTranscripts(before: now.addingTimeInterval(-Self.transcriptRetention))
        } catch {
            Self.logger.error("transcript_cleanup_failed")
        }
        recentCalls = ((try? await api.get("/v1/calls")) as CallsResponse?)?.calls ?? recentCalls
        let waiting = recentCalls.filter { $0.endedAt == nil }.map(\.id)
        unfinishedCalls = (try? database.transcripts(callIds: waiting)) ?? []
        let local = Set(unfinishedCalls.map(\.callId))
        let pending = ((try? await api.get("/v1/calls/pending")) as PendingReviewsResponse?)?.calls ?? pendingReviews
        pendingReviews = pending.filter { !local.contains($0.call.id.uuidString) && !$0.items.isEmpty }
    }

    func startCall(_ kind: CallKind = .manual, callKitID: UUID? = nil) {
        guard activeCall == nil else { return }
        let session = CallSession(kind: kind, store: self, callKitID: callKitID)
        activeCall = session
        Task { await session.start() }
    }

    func resumeCall(_ record: TranscriptRecord) {
        guard activeCall == nil else { return }
        let session = CallSession(resuming: record, store: self)
        activeCall = session
        Task { await session.finish() }
    }

    func resumeReview(_ pending: PendingReview) {
        guard activeCall == nil else { return }
        activeCall = CallSession(reviewing: pending, store: self)
    }

    func memories() async throws -> [MemoryDTO] {
        let response: MemoriesResponse = try await api.get("/v1/memories")
        return response.memories
    }

    func forget(_ memory: MemoryDTO) async throws {
        try await api.delete("/v1/memories/\(memory.id.uuidString)")
        for record in try self.memory.all() where record.body == memory.body {
            if let id = record.id { try self.memory.forget(id) }
        }
    }

    func callEndedBySystem(_ callKitID: UUID) {
        guard let session = activeCall, session.owns(callKitID: callKitID) else { return }
        Task { await session.hangUp() }
    }

    func recordCallOutcome(kind: CallKind, answered: Bool) {
        try? database.record(CallOutcome(at: .now, kind: kind.rawValue, answered: answered, place: sources.currentPlace()))
    }
}
