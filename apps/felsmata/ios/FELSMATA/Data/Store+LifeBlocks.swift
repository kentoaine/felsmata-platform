import Foundation

extension Store {
    @discardableResult
    func saveLifeBlock(_ block: LifeBlock) throws -> Task<Void, Never> {
        try database.save(block)
        var reschedule = block.blocksCalls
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
        callFeedback = nil
        if database.owner != nil { PlaceReader.shared.reload() }
        lifeBlocks = []
        lifeRoutine = LifeRoutine()
        lookahead = Lookahead()
        rebuild(now: .now, replaceEmptyTimeline: true)
    }

    func refreshLifeBlocks(rescheduleCalls: Bool = true) -> Task<Void, Never> {
        let now = Date.now
        refreshFutureBusy(now: now)
        rebuild(now: now, replaceEmptyTimeline: true)
        return Task {
            await ensureLookahead(now: now)
            async let plan: Void = refreshPlan(now: now)
            if rescheduleCalls { await scheduleCalls(now: now) }
            await plan
        }
    }
}
