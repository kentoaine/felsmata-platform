import Foundation
import Testing
@testable import FELSMATA

private actor PreferenceRecorder {
    let server = SampleServer()
    private(set) var accepted: [UUID] = []
    private(set) var schedule: Data?
    private var rejectOnce: String?

    init(rejectOnce: String? = nil) { self.rejectOnce = rejectOnce }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if let rejectOnce, path.hasSuffix(rejectOnce) {
            self.rejectOnce = nil
            throw APIClient.Failure.offline
        }
        if path.hasSuffix("/apply") {
            struct Selection: Decodable { let acceptedIds: [UUID] }
            accepted = try JSONDecoder().decode(Selection.self, from: request.httpBody ?? Data()).acceptedIds
        }
        if request.httpMethod == "PUT", path == "/v1/calls/schedule" { schedule = request.httpBody }
        return try await server.respond(to: request)
    }
}

@MainActor
struct CallPreferenceTests {
    private func store(_ recorder: PreferenceRecorder) throws -> Store {
        let sample = try #require(SampleData.store(server: recorder.server))
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: sample.api.accessToken,
                            transport: { try await recorder.respond(to: $0) })
        return Store(api: api, database: sample.database, sources: sample.sources)
    }

    @Test func onlyApprovedChangesReachProfileLocalBlocksAndNextSchedule() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        let session = CallSession.sample("rules", store: store)
        try #require(session.items.count == 3)
        #expect(session.items.allSatisfy { !$0.on && $0.callRule != nil })
        session.items[0].on = true
        session.items[2].on = true
        #expect(await session.apply())
        #expect(await recorder.accepted == [session.items[0].id, session.items[2].id])
        #expect(store.profile?.morningCallMinutes == 540)
        #expect(store.profile?.eveningCallMinutes == 1320)
        #expect(try store.memory.all().isEmpty)
        let rows = try store.database.lifeBlocks()
        #expect(rows == store.lifeBlocks)
        #expect(rows.count == 1 && rows.first?.blocksCalls == true && rows.first?.blocksTasks == false)
        #expect(rows.first?.schedule == .weekly(weekdays: [4], startMinute: 780, endMinute: 960))
        let body = try #require(await recorder.schedule)
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(json["morningMinutes"] as? Int == 540 && json["eveningMinutes"] as? Int == 1320)
        let spans = try #require(json["avoidCalls"] as? [[String: String]])
        #expect(!spans.isEmpty && spans.allSatisfy { Set($0.keys) == ["start", "end"] })
        #expect(!(await session.apply()))
    }

    @Test(arguments: ["/apply", "/v1/me"])
    func failureBeforeSavingDoesNotChangeTheScheduleAndRetrySendsExplicitStop(path: String) async throws {
        let recorder = PreferenceRecorder(rejectOnce: path)
        let store = try store(recorder)
        let session = CallSession.sample("rules", store: store)
        session.items[1].on = true
        #expect(!(await session.apply()))
        #expect(session.applyFailure != nil && store.profile == nil)
        #expect(await recorder.schedule == nil)
        if path == "/apply" { #expect(await recorder.server.requests.isEmpty) }
        #expect(try store.database.lifeBlocks().isEmpty)
        #expect(await session.apply())
        #expect(session.applyFailure == nil)
        #expect(store.profile?.morningCallMinutes == 480)
        #expect(store.profile?.eveningCallMinutes == nil)
        let body = try #require(await recorder.schedule)
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(json["eveningMinutes"] is NSNull)
        #expect(json["avoidCalls"] == nil)
    }

    @Test func newDecisionReplacesOnlyTheSameDaysAndInterval() throws {
        let db = try LocalDatabase(path: nil)
        func block(_ days: Set<Int>, _ tasks: Bool) -> LifeBlock {
            LifeBlock(kind: .other, blocksTasks: tasks, schedule: .weekly(weekdays: days, startMinute: 1320, endMinute: 60))
        }
        let both = block([2, 4], false)
        try db.save(both)
        let split = try db.saveCallBlocks([block([4], true)])
        #expect(split.count == 2)
        #expect(split.first(where: { $0.id == both.id })?.schedule == block([2], false).schedule)
        let changed = try #require(split.first { $0.blocksTasks })
        let updated = try db.saveCallBlocks([block([4], false), block([4], false)])
        #expect(updated.count == 2 && updated.allSatisfy { $0.blocksCalls && !$0.blocksTasks })
        #expect(updated.first(where: { $0.id == changed.id })?.schedule == changed.schedule)
        var named = block([6], false)
        named.name = "予定の枠"
        try db.save(named)
        let saved = try db.saveCallBlocks([block([6], true)])
        #expect(saved.count == 3)
        #expect(saved.first(where: { $0.id == named.id })?.name == named.name)
        #expect(saved.first(where: { $0.id == named.id })?.blocksTasks == true)
    }

    @Test func missingHoursCannotSilentlyStopACallAndNextDayIsVisible() throws {
        #expect(CallPreference(CallRuleDTO(kind: .morning)) == nil)
        #expect(CallPreference(CallRuleDTO(kind: .stopMorning)) == .morning(nil))
        #expect(CallPreference(CallRuleDTO(kind: .evening, minutes: 1500))?.title == "夜 翌1:00")
        let data = Data(#"{"callRule":{"kind":"avoid","weekdays":[4],"startMinute":1320,"endMinute":60,"blocksTasks":true}}"#.utf8)
        let detail = try APIClient.decoder.decode(CallItemDetail.self, from: data)
        let rule = try #require(detail.callRule.flatMap(CallPreference.init))
        #expect(rule.title.contains("翌1:00") && rule.note == "電話と作業を避ける")
    }

    @Test func skippingEverySuggestionDoesNotWritePreferences() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        await CallSession.sample("rules", store: store).skipAll()
        #expect(await recorder.accepted.isEmpty)
        #expect(await recorder.schedule == nil)
        #expect(!(await recorder.server.requests).contains("PUT /v1/me"))
        #expect(try store.database.lifeBlocks().isEmpty)
    }

    @Test func evenMoreThanFourHundredIntervalsNeverReopenABlockedTime() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let starts = (0...400).map { now.addingTimeInterval(TimeInterval($0 * 600)) }
        let blocks = starts.map { LifeBlock(kind: .other, schedule: .once(start: $0, end: $0.addingTimeInterval(300))) }
        let quiet = LifeBlockSchedule.callBusy(calendarEvents: [], blocks: blocks, now: now).avoidCalls
        #expect(quiet.count == 400)
        #expect(starts.allSatisfy { at in quiet.contains { $0.start <= at && at < $0.end } })
    }
}
