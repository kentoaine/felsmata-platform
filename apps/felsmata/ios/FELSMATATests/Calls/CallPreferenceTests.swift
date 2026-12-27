import Foundation
import Testing
@testable import FELSMATA

private actor PreferenceRecorder {
    let server = SampleServer()
    private(set) var accepted: [UUID] = []
    private(set) var schedule: Data?
    private(set) var plan: Data?
    private(set) var applyCount = 0
    private(set) var supportsMemoryChanges = false
    private var rejectOnce: String?

    init(rejectOnce: String? = nil) { self.rejectOnce = rejectOnce }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if let rejectOnce, path.hasSuffix(rejectOnce) {
            self.rejectOnce = nil
            throw APIClient.Failure.offline
        }
        if path.hasSuffix("/apply") {
            applyCount += 1
            struct Selection: Decodable { let acceptedIds: [UUID] }
            accepted = try JSONDecoder().decode(Selection.self, from: request.httpBody ?? Data()).acceptedIds
            supportsMemoryChanges = request.url?.query == "supportsMemoryChanges=true&supportsMissedCalls=true&supportsEveningShifts=true&supportsDayAnswers=true&supportsActionProgress=true"
        }
        if request.httpMethod == "PUT", path == "/v1/calls/schedule" { schedule = request.httpBody }
        if path == "/v1/plan/today" { plan = request.httpBody }
        return try await server.respond(to: request)
    }
}

@MainActor
struct CallPreferenceTests {
    @Test(arguments: ["task", "plan"])
    func agreedActionCountIsIndependentOfQuantityAndOlderMinutes(group: String) throws {
        let json = #"{"minutes":25,"actionCount":2,"quantity":40,"startAt":"2026-12-11T04:00:00Z"}"#
        let detail = try APIClient.decoder.decode(CallItemDetail.self, from: Data(json.utf8))
        var row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: group, title: "スライドを作る", detail: detail)
        let accepted = try #require(ReviewItem(row, calendar: Timestamp.planCalendar))
        #expect(accepted.note == "行動2個・▶ 12/11 13:00")
        row.detail.actionCount = nil
        #expect(ReviewItem(row, calendar: Timestamp.planCalendar)?.note == "▶ 12/11 13:00")
        row.detail.actionCount = 1
        #expect(ReviewItem(row, calendar: Timestamp.planCalendar)?.note == "行動1個・▶ 12/11 13:00")
        row.detail.actionCount = 0
        #expect(ReviewItem(row) == nil)
        row.detail.actionCount = -1
        #expect(ReviewItem(row) == nil)
        row.detail.actionCount = 2
        row.detail.restMinutes = 20
        #expect(ReviewItem(row) == nil)
        row.detail.restMinutes = nil
        row.itemGroup = "memory"
        #expect(ReviewItem(row) == nil)
    }

    @Test func agreedActionCountMustBeAnInteger() {
        #expect(throws: DecodingError.self) {
            try APIClient.decoder.decode(CallItemDetail.self, from: Data(#"{"actionCount":1.5}"#.utf8))
        }
    }

    private func store(_ recorder: PreferenceRecorder) throws -> Store {
        let sample = try #require(SampleData.store(server: recorder.server))
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: sample.api.accessToken,
                            transport: { try await recorder.respond(to: $0) })
        return Store(api: api, database: sample.database, sources: sample.sources)
    }

    @Test func memoryChangesRequireSelectionAndUpdateTheIndexAfterSuccessOnly() async throws {
        let recorder = PreferenceRecorder(rejectOnce: "/apply")
        let store = try store(recorder)
        let session = CallSession.sample("memory", store: store)
        try #require(session.items.count == 3)
        #expect(session.items.map { $0.memoryChange?.action } == [.add, .update, .remove])
        #expect(session.items.allSatisfy { !$0.on })
        let original = session.items.compactMap { $0.memoryChange?.before }
        let unaffected = "毎週月曜は提出物を確認する"
        try store.memory.remember(original + [unaffected])
        #expect(ReviewSelection(session.items).ids.isEmpty)
        session.items[1].on = true
        session.items[2].on = true
        #expect(!(await session.apply()))
        #expect(Set(try store.memory.all().map(\.body)) == Set(original + [unaffected]))
        #expect(await session.apply())
        #expect(await recorder.supportsMemoryChanges)
        #expect(await recorder.accepted == session.items.dropFirst().map(\.id))
        #expect(Set(try store.memory.all().map(\.body)) == Set([session.items[1].title, unaffected]))
        #expect(!(await session.apply()))
    }

    @Test func approvedMemoryRetriesOnlyTheLocalWriteAndCannotBeSkipped() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        let session = CallSession.sample("memory", store: store)
        let original = try #require(session.items[1].memoryChange?.before)
        try store.memory.remember([original])
        try await store.database.queue.write { db in
            try db.execute(sql: "CREATE TRIGGER rejectIndex BEFORE INSERT ON memory BEGIN SELECT RAISE(ABORT, 'rejected'); END")
        }
        session.items[1].on = true
        #expect(!(await session.apply()))
        #expect(session.selectionLocked && session.applyFailure != nil)
        #expect(try store.memory.all().map(\.body) == [original])
        await session.skipAll()
        try await store.database.queue.write { db in try db.execute(sql: "DROP TRIGGER rejectIndex") }
        #expect(await session.apply())
        #expect(await recorder.applyCount == 1)
        #expect(try store.memory.all().map(\.body) == [session.items[1].title])
    }

    @Test func memoryReviewPresentsTheActionAndBothSidesOfAnEdit() throws {
        let session = CallSession.sample("memory", store: try store(PreferenceRecorder()))
        let rows = try session.items.map { item in
            MemoryChangeRow(change: try #require(item.memoryChange), title: item.title)
        }
        #expect(ReviewGroup.memory.rawValue == "覚えていること")
        #expect(rows.map(\.symbol) == ["plus", "arrow.right", "minus"])
        #expect(rows.map(\.spoken) == ["追加、下書きは手書きで始める", "変更、ゼミは火曜の午後から、ゼミは木曜の午後へ", "削除、毎週金曜に実験がある"])
    }

    @Test func addingKeepsUnselectedOriginalAndSkippingDoesNotWrite() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        let session = CallSession.sample("memory", store: store)
        let before = try #require(session.items.last?.memoryChange?.before)
        try store.memory.remember([before])
        session.items[0].on = true
        #expect(await session.apply())
        #expect(await recorder.accepted == [session.items[0].id])
        let expected = Set([session.items[0].title, before])
        #expect(Set(try store.memory.all().map(\.body)) == expected)
        let skipped = CallSession.sample("memory", store: store)
        skipped.items[2].on = true
        await skipped.skipAll()
        #expect(await recorder.applyCount == 2)
        #expect(await recorder.accepted.isEmpty)
        #expect(Set(try store.memory.all().map(\.body)) == expected)
    }

    @Test func memoryReviewDecodesBothVersionsAndRejectsAmbiguousActions() throws {
        let old = "講義は月曜の午前"
        let id = UUID()
        let data = Data(#"{"action":"update","id":"\#(id)","before":"\#(old)"}"#.utf8)
        let change = try APIClient.decoder.decode(MemoryChangeDTO.self, from: data)
        var item = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "memory", title: "講義は火曜の午前",
                               detail: CallItemDetail(memoryChange: change))
        #expect(ReviewItem(item)?.memoryChange?.before == old)
        #expect(ReviewItem(item)?.on == false)
        item.detail.callRule = CallRuleDTO(kind: .stopMorning)
        #expect(ReviewItem(item) == nil)
        item.detail = CallItemDetail(memoryChange: MemoryChangeDTO(action: .remove, id: id))
        #expect(ReviewItem(item) == nil)
        item.detail = CallItemDetail(memoryChange: MemoryChangeDTO(action: .add, id: id, before: old))
        #expect(ReviewItem(item) == nil)
        item.detail = CallItemDetail()
        #expect(ReviewItem(item)?.on == true)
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
        #expect(store.profile?.morningCallAuto == false)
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

    @Test func approvedRestRefreshesPlanAndCallExclusionsWithOnlyAnonymousTimes() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        await store.load()
        let session = CallSession.sample("rest", store: store)
        let start = Date(timeIntervalSince1970: Date.now.timeIntervalSince1970.rounded(.down) - 60)
        let end = start.addingTimeInterval(20 * 60)
        let id = try #require(session.callID)
        let detail = CallItemDetail(startAt: Timestamp.format(start), restMinutes: 20)
        let item = CallItemDTO(id: id, callId: id, itemGroup: "plan", title: "休息", detail: detail)
        session.items = [try #require(ReviewItem(item))]
        #expect(!session.items[0].on && session.items[0].note.isEmpty)
        #expect(try store.database.lifeBlocks().isEmpty)

        session.items[0].on = true
        #expect(await session.apply())
        #expect(await recorder.accepted.isEmpty)
        #expect(try store.memory.all().isEmpty)
        let expected = LifeBlock(id: id, kind: .other, name: "休息", schedule: .once(start: start, end: end))
        #expect(try store.database.lifeBlocks() == [expected])
        #expect(store.lifeBlocks == [expected])
        #expect(store.timeline.contains { $0.kind == .fixed && $0.name == "休息" })
        let plan = try #require(await recorder.plan)
        let schedule = try #require(await recorder.schedule)
        let body = try #require(JSONSerialization.jsonObject(with: plan) as? [String: Any])
        let events = try #require(body["events"] as? [[String: Any]])
        let span = try #require(events.first { $0["noTaskOnly"] as? Bool == true })
        #expect(Set(span.keys) == ["start", "end", "noTaskOnly"])
        let requestTime = try #require((body["now"] as? String).flatMap(Timestamp.parse))
        let dayEnd = FutureBusy.window(now: requestTime).lowerBound
        #expect(span["start"] as? String == Timestamp.format(max(start, dayEnd.addingTimeInterval(-86_400))))
        #expect(span["end"] as? String == Timestamp.format(min(end, dayEnd)))
        let rules = try #require(JSONSerialization.jsonObject(with: schedule) as? [String: Any])
        let quiet = try #require(rules["avoidCalls"] as? [[String: String]])
        #expect(quiet == [["start": Timestamp.format(requestTime), "end": Timestamp.format(end)]])
        #expect(!(await session.apply()))
        try await store.removeLifeBlock(id: id).value
        #expect(try store.database.lifeBlocks().isEmpty)
        #expect(!store.timeline.contains { $0.name == "休息" })
    }

    @Test func unselectedRestDoesNotChangeTheDeviceOrReachTheServer() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        let session = CallSession.sample("rest", store: store)
        try #require(session.items.count == 1 && !session.items[0].on)
        await session.skipAll()
        #expect(try store.database.lifeBlocks().isEmpty)
        #expect(try store.memory.all().isEmpty)
        #expect(await recorder.accepted.isEmpty)
        #expect(await recorder.schedule == nil)
        #expect(await recorder.plan == nil)
    }

    @Test func approvedPlacementRulesAreLocalAndWaitForSuccessWithoutReschedulingCalls() async throws {
        let recorder = PreferenceRecorder(rejectOnce: "/apply")
        let store = try store(recorder)
        let me: MeResponse = try await store.api.get("/v1/me")
        store.profile = me.profile
        let session = CallSession.sample("placement", store: store)
        try #require(session.items.count == 3)
        #expect(session.items.allSatisfy { !$0.on && $0.isPlacement })
        #expect(session.items.map(\.title) == ["毎週月・水　9:00–10:00", "予定の前 30分", "予定の後 20分"])
        #expect(session.items.map(\.note) == ["", "4:00–12:00", "すべての予定"])
        #expect(session.items.map(\.placementSymbol) == ["repeat", "arrow.left", "arrow.right"])
        session.items[0].on = true
        session.items[1].on = true
        #expect(!(await session.apply()))
        #expect(try store.database.lifeBlocks().isEmpty)
        #expect(await recorder.plan == nil)
        #expect(await session.apply())
        #expect(await recorder.accepted.isEmpty)
        #expect(await recorder.schedule == nil)
        #expect(await recorder.plan != nil)
        #expect(try store.database.lifeBlocks() == session.items.prefix(2).compactMap(\.localBlock))
        #expect(store.lifeBlocks.allSatisfy { $0.blocksTasks && !$0.blocksCalls })
        #expect(try store.memory.all().isEmpty)
    }

    @Test func localPlacementRetryDoesNotRepeatTheServerWrite() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        let session = CallSession.sample("placement", store: store)
        try #require(session.items.count == 3)
        session.items[2].on = true
        try await store.database.queue.write { db in
            try db.execute(sql: "CREATE TRIGGER rejectRule BEFORE INSERT ON lifeSpan BEGIN SELECT RAISE(ABORT, 'rejected'); END")
        }
        #expect(!(await session.apply()))
        #expect(session.selectionLocked && session.applyFailure != nil)
        #expect(try store.database.lifeBlocks().isEmpty)
        try await store.database.queue.write { db in try db.execute(sql: "DROP TRIGGER rejectRule") }
        #expect(await session.apply())
        #expect(await recorder.applyCount == 1)
        #expect(try store.database.lifeBlocks().map(\.id) == [session.items[2].id])
    }

    @Test func skippedPlacementRulesLeaveNoRecords() async throws {
        let recorder = PreferenceRecorder()
        let store = try store(recorder)
        let session = CallSession.sample("placement", store: store)
        await session.skipAll()
        #expect(await recorder.applyCount == 1)
        #expect(await recorder.accepted.isEmpty)
        #expect(await recorder.plan == nil)
        #expect(await recorder.schedule == nil)
        #expect(try store.database.lifeBlocks().isEmpty)
        #expect(try store.memory.all().isEmpty)
    }

    @Test func savingRestPrunesOnlyOneOffBlocksThatEndedMoreThanAWeekAgo() throws {
        let db = try LocalDatabase(path: nil)
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func once(_ end: Date) -> LifeBlock {
            LifeBlock(kind: .other, schedule: .once(start: end.addingTimeInterval(-1200), end: end))
        }
        let cutoff = now.addingTimeInterval(-7 * 86_400)
        let weekly = LifeBlock(kind: .other, schedule: .weekly(weekdays: [2], startMinute: 60, endMinute: 120))
        let keep = [once(cutoff), once(cutoff.addingTimeInterval(1)), weekly]
        for block in keep + [once(cutoff.addingTimeInterval(-1))] { try db.save(block) }
        let rest = once(now.addingTimeInterval(3600))
        let saved = try db.saveCallBlocks([rest, rest, once(cutoff.addingTimeInterval(-1))], now: now)
        #expect(saved == keep + [rest])
        #expect(try db.lifeBlocks() == saved)
    }

    @Test func invalidOrTaskBoundRestNeverBecomesAPlan() throws {
        let start = "2026-12-08T13:00:00+09:00"
        let detail = CallItemDetail(startAt: start, restMinutes: 10)
        var item = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "plan", title: "休息", detail: detail)
        let row = try #require(ReviewItem(item, calendar: Timestamp.planCalendar))
        #expect(row.title == "13:00–13:10")
        for invalid in [CallItemDetail(restMinutes: 20), CallItemDetail(startAt: start, restMinutes: 9),
                        CallItemDetail(startAt: start, restMinutes: 61), CallItemDetail(startAt: start, taskId: UUID(), restMinutes: 20)] {
            item.detail = invalid
            #expect(ReviewItem(item) == nil)
        }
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
