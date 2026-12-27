import Foundation

extension Store {
    func removePlaces() throws {
        try database.removePlaces()
        clearPlannedPlaces()
        callFeedback?.outcome.place = nil
        for index in lifeBlocks.indices { lifeBlocks[index].place = nil }
    }

    func refreshPlaces() {
        let now = Date.now
        readPlanCalendar(now: now)
        Task { await refreshPlan(now: now) }
    }

    @discardableResult
    func saveLifeBlock(_ block: LifeBlock, replacing previous: UUID? = nil) throws -> Task<Void, Never> {
        try database.save(block, replacing: previous)
        var reschedule = block.blocksCalls || lifeBlocks.contains { $0.id == previous && $0.blocksCalls }
        if let previous, previous != block.id { lifeBlocks.removeAll { $0.id == previous } }
        if let index = lifeBlocks.firstIndex(where: { $0.id == block.id }) {
            reschedule = reschedule || lifeBlocks[index].blocksCalls
            lifeBlocks[index] = block
        } else {
            lifeBlocks.append(block)
        }
        return refreshLifeBlocks(rescheduleCalls: reschedule)
    }

    @discardableResult
    func removeLifeBlock(id: UUID) throws -> Task<Void, Never> {
        try database.removeLifeBlock(id: id)
        let reschedule = lifeBlocks.contains { $0.id == id && $0.blocksCalls }
        lifeBlocks.removeAll { $0.id == id }
        return refreshLifeBlocks(rescheduleCalls: reschedule)
    }

    @discardableResult
    func saveLifeRoutine(_ routine: LifeRoutine) throws -> Task<Void, Never> {
        try database.save(routine)
        lifeRoutine = routine
        return Task { await refreshPlan() }
    }

    func eraseLocalRecords() throws {
        try database.eraseAll()
        summarizingCallIDs.removeAll()
        unfinishedCalls.removeAll()
        unconfirmedAgreements.removeAll()
        pendingReviews = serverReviews
        try eraseIntake()
        clearPlannedPlaces()
        callFeedback = nil
        if database.owner != nil { PlaceReader.shared.reload() }
        lifeBlocks = []
        lifeRoutine = LifeRoutine()
        lookahead = Lookahead()
        replies.clear()
        Task { await questionNotices.erase() }
        rebuild(now: .now, replaceEmptyTimeline: true)
    }

    func refreshLifeBlocks(rescheduleCalls: Bool = true) -> Task<Void, Never> {
        let now = sources.now()
        refreshFutureBusy(now: now)
        rebuild(now: now, replaceEmptyTimeline: true)
        return Task {
            await ensureLookahead(now: now)
            await refreshPlan(now: now, syncCalls: !rescheduleCalls)
            if rescheduleCalls { await scheduleCalls(now: now) }
        }
    }
}
