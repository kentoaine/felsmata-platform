import Foundation
import GRDB

/// 通話まわりの操作。通話を始める・まとめをやり直す・確かめていない項目を出す・反映した記憶を見て消す。
extension Store {
    @discardableResult
    func scheduleCalls(now: Date, background: Bool = false, suggestion: PlaceSuggestion.Trigger? = nil,
                       promptChange: Bool = false) async -> Bool {
        guard !schedulingStopped, !Task.isCancelled else { return false }
        let previous = callScheduleWrite
        let write = Task<Bool, Never> { [self] in
            _ = await previous?.value
            guard !Task.isCancelled, !schedulingStopped else { return false }
            do {
                if background { return try await refreshBackgroundSchedule(now: now, suggestion: suggestion) }
                return try await writeCallSchedule(now: now)
            } catch {
                guard !Task.isCancelled, !schedulingStopped else { return false }
                Self.logger.error("schedule_update_failed")
                if promptChange {
                    callPrompts.didSync(false)
                    if case APIClient.Failure.offline = error {
                        callPrompts.retry.schedule { [weak self] in self?.syncCallPrompts() }
                    }
                }
                return false
            }
        }
        callScheduleWrite = write
        return await withTaskCancellationHandler { await write.value } onCancel: { write.cancel() }
    }

    func writeCallSchedule(now: Date) async throws -> Bool {
        guard !Task.isCancelled, !schedulingStopped, let profile else { return false }
        let timing = try database.callTiming(now: now)
        let history = try database.metrics(lastDays: CallPlanner.wakeHistoryDays)
        let from = now.addingTimeInterval(-EventEnd.callDelay)
        let upcoming = sources.events(from, now.addingTimeInterval(TimeInterval(CallPlanner.busyDays * 86_400)))
        var rules = CallPlanner.rules(profile: profile, events: upcoming, now: now, timing: timing,
                                      currentPlace: sources.currentPlace(), lifeBlocks: lifeBlocks, metrics: history)
        let possible = rules.checkinAfter.map { ScheduledCalls.Ring(at: $0.addingTimeInterval(EventEnd.callDelay), kind: "checkin") }
        let safe = EventEnd.times(events: upcoming, calls: possible, profile: profile, blocks: lifeBlocks, now: now)
        try await EventEnd.cancelPending(keeping: safe, database: database)
        try Task.checkCancellation()
        guard !schedulingStopped, profile.allowsAdditionalAI == self.profile?.allowsAdditionalAI else { return false }
        if let place = rules.place, sources.currentPlace()?.current(at: now)?.scheduleLabel != place.label {
            rules.place = nil
        }
        addCallPrompts(to: &rules, now: now)
        let placed: ScheduledCalls = try await api.send("PUT", "/v1/calls/schedule", rules)
        try Task.checkCancellation()
        guard !schedulingStopped else { return false }
        callPrompts.didSync(true)
        let dates = EventEnd.times(events: upcoming, calls: placed.calls, profile: profile, blocks: lifeBlocks, now: now)
        try await EventEnd.schedule(dates, database: database)
        return true
    }

    func sendEventTasks() async {
        guard !sendingEventTasks else { return }
        sendingEventTasks = true
        defer { sendingEventTasks = false }
        do {
            while let row = try EventEnd.pending(in: database).first, let title = row.pendingTitle {
                try await addTask(NewTaskInput(title: title, externalId: row.id))
                _ = try await database.queue.write { db in
                    try EventEnd.filter(key: row.id).updateAll(db, Column("pendingTitle").set(to: nil))
                }
            }
        } catch {
            Self.logger.error("event_task_pending")
        }
    }

    /// 通話の履歴を読み直し、まとめが済んでいないのに端末に記録が残っている通話と、まだ確かめていない項目を拾う。
    func refreshCalls(now: Date = .now, including latest: PendingReview? = nil) async {
        do {
            unconfirmedAgreements = try database.refreshCallRecords(since: now.addingTimeInterval(-Self.transcriptRetention))
        } catch {
            Self.logger.error("transcript_cleanup_failed")
        }
        recentCalls = ((try? await api.get("/v1/calls")) as CallsResponse?)?.calls ?? recentCalls
        let ended = Set(recentCalls.filter { $0.endedAt != nil }.map { $0.id.uuidString })
        unfinishedCalls = ((try? database.transcripts()) ?? []).filter { !ended.contains($0.callId) }
        var pending = (try? await api.pendingCalls())?.calls ?? serverReviews
        if let latest, !pending.contains(where: { $0.call.id == latest.call.id }) {
            pending.insert(latest, at: 0)
        }
        updatePendingReviews(pending)
    }

    func checkAgreements(callID: UUID, at: Date, notes: [NotedItem], reviewed: [ReviewItem]) {
        guard notes.contains(where: { $0.candidateId != nil }) else { return }
        var accounted = Set(reviewed.compactMap(\.candidateID))
        let titles = notes.compactMap { note -> String? in
            guard let id = note.candidateId, accounted.insert(id).inserted else { return nil }
            return note.title
        }
        guard !titles.isEmpty else { return dismissAgreements(callID) }
        let notice = UnconfirmedAgreements(id: callID, at: at, titles: titles)
        do { try database.queue.write { db in try notice.save(db) } }
        catch { Self.logger.error("agreement_notice_save_failed") }
        unconfirmedAgreements.removeAll { $0.id == callID }
        unconfirmedAgreements.insert(notice, at: 0)
    }

    func dismissAgreements(_ id: UUID) {
        guard unconfirmedAgreements.contains(where: { $0.id == id }) else { return }
        do {
            _ = try database.queue.write { db in try UnconfirmedAgreements.deleteOne(db, key: id) }
            unconfirmedAgreements.removeAll { $0.id == id }
        } catch { Self.logger.error("agreement_notice_remove_failed") }
    }

    private func updatePendingReviews(_ calls: [PendingReview]) {
        let local = Set(unfinishedCalls.map(\.callId))
        pendingReviews = includingLocalReviews(in: calls).filter { !local.contains($0.call.id.uuidString) && !$0.items.isEmpty }
    }

    func refreshedReview(callID: UUID, keeping items: [ReviewItem]) async throws -> [ReviewItem] {
        let pending = try await api.pendingCalls()
        updatePendingReviews(pending.calls)
        await refreshContext()
        let latest = pending.calls.first { $0.call.id == callID }
        let current = latest.map { reviewItems($0.items, for: $0.call) } ?? []
        return current + items.filter { $0.localBlock != nil }
    }

    func answerCall(_ invitation: CallInvitation, id: UUID) {
        guard !schedulingStopped else { return CallKitService.shared.end(id) }
        switch activeCall?.phase {
        case .connecting, .talking: return CallKitService.shared.end(id)
        case .review, .failed, .wrappingUp: activeCall = nil
        case nil: break
        }
        beginCall(CallSession(kind: invitation.kind, store: self, callKitID: id, invitation: invitation), incoming: true)
    }

    func closeCall(_ session: CallSession) {
        if activeCall === session { activeCall = nil }
    }

    func startCall(_ kind: CallKind = .manual, about subject: CallInvitation? = nil) {
        guard activeCall == nil, !schedulingStopped else { return }
        if kind == .manual || kind == .intake, profile?.needsAIIntroduction == true {
            callAfterAIIntroduction = kind
            showsAIIntroduction = true
            return
        }
        beginCall(CallSession(kind: kind, store: self, invitation: subject), incoming: false)
    }

    /// 前の版に同意した人へ、増えた渡すものを 1 度だけ見せる。同意が切れているあいだは、AI を使う機能が止まるため、通話を待たない。
    func confirmOutdatedAIConsent() {
        guard activeCall == nil, !schedulingStopped, let profile, profile.hasOutdatedAIConsent, profile.needsAIIntroduction else { return }
        callAfterAIIntroduction = nil
        showsAIIntroduction = true
    }

    private func beginCall(_ session: CallSession, incoming: Bool) {
        showsAIIntroduction = false
        let outcome = recordCallOutcome(kind: session.kind, response: .answered, at: .now, save: incoming)
        callFeedback = (session.id, outcome)
        activeCall = session
        Task { await updateQuestionNotice() }
        Task { await session.start(requestMicrophone: sources.requestMicrophone) }
    }

    func resumeCall(_ record: TranscriptRecord) {
        guard activeCall == nil, !summarizingCallIDs.contains(record.callId) else { return }
        let session = CallSession(resuming: record, store: self)
        activeCall = session
        Task { await session.finish() }
    }

    func memories() async throws -> [MemoryDTO] {
        let owner = profile?.userId
        let response: MemoriesResponse = try await api.get("/v1/memories")
        guard !schedulingStopped, owner == profile?.userId else { return [] }
        do { try memory.identify(response.memories) }
        catch { Self.logger.error("memory_identity_update_failed") }
        return response.memories
    }

    func forget(_ memory: MemoryDTO) async throws {
        try await api.delete("/v1/memories/\(memory.id.uuidString)")
        try self.memory.remember(changes: [.init(before: memory.body, beforeID: memory.id)])
    }

    func callEndedBySystem(_ callKitID: UUID) {
        guard let session = activeCall, session.owns(callKitID: callKitID) else { return }
        Task { await session.hangUp() }
    }

    @discardableResult
    func recordCallOutcome(kind: CallKind, response: CallOutcome.Response, at: Date, save: Bool = true) -> CallOutcome {
        let outcome = CallOutcome(at: at, kind: kind.rawValue, response: response, place: sources.currentPlace()?.current(at: at))
        guard save else { return outcome }
        do {
            let recorded = try database.record(outcome)
            Task { await scheduleCalls(now: .now) }
            return recorded
        } catch {
            Self.logger.error("call_outcome_failed")
            return outcome
        }
    }

    func markBadTime(sessionID: UUID) throws {
        guard var feedback = callFeedback, feedback.sessionID == sessionID else { return }
        feedback.outcome.response = .badTime
        feedback.outcome = try database.record(feedback.outcome)
        callFeedback = feedback
        Task { await scheduleCalls(now: .now) }
    }
}
