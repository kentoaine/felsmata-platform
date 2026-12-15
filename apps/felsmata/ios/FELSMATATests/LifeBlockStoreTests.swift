import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct LifeBlockStoreTests {
    @Test func removingTaskOnlyRulesClearsPlanAndCallMemoryWithoutReschedulingCalls() async throws {
        let day = try #require(Timestamp.date(day: Timestamp.planDay(.now), calendar: Timestamp.planCalendar))
        func at(_ hour: Int) -> Date { day.addingTimeInterval(TimeInterval(hour * 3600)) }
        let now = at(8)
        let server = SampleServer(now: now)
        let sample = try #require(SampleData.store(server: server))
        var sources = sample.sources
        let event = BusyInterval(start: at(9), end: at(10), title: "架空の予定")
        var calendar = [event, BusyInterval(start: at(39), end: at(40), title: "架空の場所")]
        sources.events = { from, to in calendar.filter { $0.end > from && $0.start < to } }
        let store = Store(api: sample.api, database: sample.database, sources: sources)
        let me: MeResponse = try await store.api.get("/v1/me")
        store.profile = me.profile
        await store.calendarChanged(now: now)
        let block = LifeBlock(kind: .other, name: "端末の規則", blocksCalls: false,
                              schedule: .event(.init(direction: .before, minutes: 30)))
        let prior = await server.requests.count
        await (try store.saveLifeBlock(block)).value
        #expect(await !server.requests.dropFirst(prior).contains("PUT /v1/calls/schedule"))
        let input = store.callStartInput(kind: .manual, now: now)
        #expect(input.localMemories == ["作業を置かない時間 8:30から30分"])
        #expect(input.day.future?.busy.last?.noTaskOnly == true)
        let text = String(decoding: try APIClient.encoder.encode(input), as: UTF8.self)
        for field in ["架空", "端末の規則", "title", "location", "place", "weekdays"] { #expect(!text.contains(field)) }

        calendar.removeLast()
        await store.calendarChanged(now: now)
        #expect(store.dayInput(now: now).future?.busy == [])
        let beforeDelete = await server.requests.count
        await (try store.removeLifeBlock(id: block.id)).value
        #expect(await !server.requests.dropFirst(beforeDelete).contains("PUT /v1/calls/schedule"))
        let removed = store.callStartInput(kind: .manual, now: now)
        #expect(removed.localMemories.isEmpty)
        #expect(removed.day.events.allSatisfy { $0.noTaskOnly != true })
        #expect(try store.database.lifeBlocks().isEmpty)
    }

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
