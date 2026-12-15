import Foundation

extension Store {
    @discardableResult
    func saveLifeBlock(_ block: LifeBlock) throws -> Task<Void, Never> {
        try database.save(block)
        if let index = lifeBlocks.firstIndex(where: { $0.id == block.id }) {
            lifeBlocks[index] = block
        } else {
            lifeBlocks.append(block)
        }
        return refreshLifeBlocks()
    }

    @discardableResult
    func removeLifeBlock(id: UUID) throws -> Task<Void, Never> {
        try database.removeLifeBlock(id: id)
        lifeBlocks.removeAll { $0.id == id }
        return refreshLifeBlocks()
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
        rebuild(now: .now, replaceEmptyTimeline: true)
    }

    private func refreshLifeBlocks() -> Task<Void, Never> {
        let now = Date.now
        rebuild(now: now, replaceEmptyTimeline: true)
        return Task {
            async let calls: Void = scheduleCalls(now: now)
            await refreshLookahead(now: now)
            await refreshPlan(now: now)
            await calls
        }
    }
}
