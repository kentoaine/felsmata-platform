import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct LifeBlockStoreTests {
    @Test func settingsReachPlanAndCallsRestoreOnLoadAndClearOffline() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let priorRequests = await server.requests.count

        let now = Date(timeIntervalSince1970: Date.now.timeIntervalSince1970.rounded(.down))
        let schedule = LifeBlock.Schedule.once(start: now.addingTimeInterval(-172_800), end: now.addingTimeInterval(172_800))
        let first = LifeBlock(kind: .other, name: "午後の予定", schedule: schedule)
        let second = LifeBlock(kind: .experiment, name: "作業時間", schedule: schedule)
        let routine = LifeRoutine(lunch: 720, prepMinutes: 30)
        let firstRefresh = try store.saveLifeBlock(first)
        await firstRefresh.value
        let requests = await server.requests.dropFirst(priorRequests)
        #expect(requests.contains("POST /v1/plan/today"))
        #expect(requests.contains("PUT /v1/calls/schedule"))
        let secondRefresh = try store.saveLifeBlock(second)
        await secondRefresh.value
        let routineRefresh = try store.saveLifeRoutine(routine)
        await routineRefresh.value

        let plan = try #require(store.plan)
        #expect(plan.events.filter { $0.title.isEmpty }.count == 2)
        #expect(!plan.events.contains { $0.title == first.name || $0.title == second.name })
        #expect(store.timeline.contains { $0.name == first.name })
        #expect(store.timeline.contains { $0.name == second.name })

        let restored = Store(api: store.api, database: store.database, sources: store.sources)
        await restored.load()
        #expect(restored.lifeBlocks == [first, second])
        #expect(restored.lifeRoutine == routine)
        #expect(restored.dayInput().meals?.lunch == 720)
        #expect(restored.dayInput().prepMinutes == 30)
        #expect(restored.timeline.contains { $0.name == first.name })
        #expect(restored.timeline.contains { $0.name == second.name })

        await server.disconnect()
        let deletionRefresh = try restored.removeLifeBlock(id: first.id)
        #expect(try restored.database.lifeBlocks() == [second])
        #expect(restored.lifeBlocks == [second])
        #expect(!restored.timeline.contains { $0.name == first.name })
        await deletionRefresh.value
        #expect(restored.timeline.contains { $0.name == second.name })
        try restored.eraseLocalRecords()
        #expect(try restored.database.lifeBlocks().isEmpty)
        #expect(try restored.database.lifeRoutine() == LifeRoutine())
        #expect(restored.lifeBlocks.isEmpty && restored.lifeRoutine == LifeRoutine())
        #expect(!restored.timeline.contains { $0.name == first.name || $0.name == second.name })
    }
}
