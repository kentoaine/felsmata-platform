import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct EventEndTests {
    let now = Timestamp.date(day: "2026-12-07", calendar: Timestamp.planCalendar) ?? .distantPast
    var profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1380, wakeMinutes: 420,
                             ringForCalls: true, metricSources: MetricSources())

    func at(_ minute: Int) -> Date { now.addingTimeInterval(Double(minute * 60)) }
    func event(_ minute: Int, duration: Int = 30) -> BusyInterval {
        BusyInterval(start: at(minute - duration), end: at(minute), title: "仮の予定")
    }

    @Test func scheduleUsesActualCheckinsAndTheTimeTheNotificationFires() {
        let blocks = [LifeBlock(kind: .other, schedule: .once(start: at(663), end: at(700))),
                      LifeBlock(kind: .other, blocksCalls: false, schedule: .once(start: at(700), end: at(740)))]
        let dates = EventEnd.times(events: [event(600), event(630, duration: 29), event(660), event(720), event(720),
                                            event(1377), event(1440 + 60), event(1440 + 600), event(2880 + 601)],
                                   calls: [.init(at: at(610), kind: "checkin"), .init(at: at(730), kind: "evening")],
                                   profile: profile, blocks: blocks, now: at(600), calendar: Timestamp.planCalendar)
        #expect(dates == [at(723), at(2043)])
    }

    @Test(arguments: [nil, false])
    func nothingIsAskedAfterAnEventUnlessTheOwnerLetsTheAppRing(setting: Bool?) {
        var quiet = profile
        quiet.ringForCalls = setting
        #expect(EventEnd.times(events: [event(660)], calls: [], profile: quiet, blocks: [], now: at(600),
                               calendar: Timestamp.planCalendar).isEmpty)
    }

    @Test func earliestTwentyFourAndOvernightBedtime() {
        var late = profile
        late.bedtimeMinutes = 1500
        let events = (0...26).map { event(1440 + $0 * 2) }.reversed()
        let dates = EventEnd.times(events: Array(events), calls: [], profile: late, blocks: [], now: at(600),
                                   calendar: Timestamp.planCalendar)
        #expect(dates == (0..<24).map { at(1443 + $0 * 2) })
    }

    @MainActor @Test func taskSurvivesFailedSendAndClearsOnlyItsContentsAfterRetry() async throws {
        let offline = try #require(SampleData.store(server: SampleServer(offline: true)))
        let db = offline.database
        let row = EventEnd(at: now)
        try await db.queue.write { db in try row.insert(db) }
        #expect(row.outcome(now: at(29)) == nil)
        #expect(row.outcome(now: at(30)) == .ignored)
        #expect(try EventEnd.respond(id: row.id, reply: .add, text: " 確認 ", database: db))
        #expect(try !EventEnd.respond(id: row.id, reply: .call, text: nil, database: db))
        await offline.sendEventTasks()
        #expect(try EventEnd.pending(in: db).map(\.pendingTitle) == ["確認"])
        let server = SampleServer()
        let online = try #require(SampleData.store(server: server))
        let restored = Store(api: online.api, database: db, sources: online.sources)
        await restored.load()
        #expect(try EventEnd.pending(in: db).isEmpty)
        #expect(restored.tasks.filter { $0.title == "確認" }.count == 1)
        let sent = try await db.queue.read { db in try EventEnd.fetchOne(db, key: row.id) }
        #expect(sent?.reply == .add)
        #expect(sent?.pendingTitle == nil)
        #expect(await server.requests.filter { $0 == "POST /v1/tasks" }.count == 1)
    }

    @MainActor @Test func coldStartReleasesWaitersEvenIfRestorationFails() async {
        let model = AppModel(config: AppConfig(info: [:]))
        let waiting = Task { await model.readyStore() }
        await Task.yield()
        await model.auth.restore()
        await model.openStore()
        #expect(await waiting.value == nil)
    }

    @MainActor @Test func calendarChangeBypassesActivationThrottleAndKeepsTitlesLocal() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let before = await server.requests.count
        await store.calendarChanged()
        let changes = await server.requests.dropFirst(before)
        #expect(changes.contains("PUT /v1/calls/schedule"))
        #expect(changes.contains("POST /v1/plan/today"))
        let title = try #require(store.events.first?.title)
        #expect(store.plan?.events.first?.title == title)
        let input = CallStartInput(kind: .manual, day: store.dayInput(), localMemories: [])
        #expect(!String(decoding: try APIClient.encoder.encode(input), as: UTF8.self).contains(title))
    }
}
