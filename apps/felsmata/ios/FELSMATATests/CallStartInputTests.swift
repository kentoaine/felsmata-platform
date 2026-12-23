import Foundation
import Testing
@testable import FELSMATA

struct CallStartInputTests {
    @MainActor @Test func memoryTopicsUseOpenTasksAndCalendarEventsInTheCurrentPlanDay() throws {
        let now = try #require(Timestamp.parse("2026-12-08T02:00:00+09:00"))
        let boundary = now.addingTimeInterval(7200)
        func task(_ title: String, planned: Bool = false, start: Date? = nil, due: Date? = nil, done: Bool = false) -> TaskItem {
            TaskItem(id: UUID(), title: title, dueAt: due, plannedAt: start, isPlannedToday: planned,
                     category: "", statusIsDone: done)
        }
        let tasks = [
            task("今日の計画", planned: true), task("着手の約束", start: now), task("締切間近", due: boundary.addingTimeInterval(-1)),
            task("完了済み", planned: true, done: true), task("明日の締切", due: boundary), task("日付なし"),
            task("明日の約束", start: boundary), task("前日の締切", due: now.addingTimeInterval(-86_400)),
        ]
        let events = [
            BusyInterval(start: now.addingTimeInterval(-7200), end: now, title: "終了した予定"),
            BusyInterval(start: now, end: boundary.addingTimeInterval(3600), title: "境界をまたぐ予定"),
            BusyInterval(start: boundary, end: boundary.addingTimeInterval(3600), title: "次の日の予定"),
            BusyInterval(start: now, end: boundary, title: "生活時間帯", noTaskOnly: true),
        ]
        let topics = Store.memoryTopics(tasks: tasks, planDate: "2026-12-07", events: events, now: now)
        #expect(topics == ["今日の計画", "着手の約束", "締切間近", "終了した予定", "境界をまたぐ予定"])
        #expect(Store.memoryTopics(tasks: tasks, planDate: "2026-12-07", events: [], now: boundary) == ["明日の締切", "明日の約束"])
        let kinds: [CallKind] = [.morning, .evening, .checkin, .nudge, .manual]
        #expect(Set(kinds.map(\.memoryQuery)).count == kinds.count)
    }

    @MainActor @Test func callKeepsPlacementRulesFirstAndOnlySendsBoundedResults() throws {
        let now = try #require(Timestamp.parse("2026-12-07T09:00:00+09:00"))
        let store = try #require(SampleData.store())
        store.tasks = [TaskItem(id: UUID(), title: "版画実習", dueAt: now, isPlannedToday: false, category: "", statusIsDone: false)]
        store.lifeBlocks = (0..<60).map { offset in
            LifeBlock(kind: .other, blocksCalls: false, schedule: .weekly(weekdays: [2], startMinute: 600 + offset, endMinute: 620 + offset))
        }
        let records = (0..<8).map { "版画実習の教材\($0)" + String(repeating: "🎨", count: 160) }
        let index = MemoryIndex(database: store.database, embedder: BigramEmbedder())
        try index.remember(records, at: now)
        let call = store.callStartInput(kind: .morning, now: now)
        #expect(call.localMemories.count == 12)
        #expect(call.localMemories.prefix(6).allSatisfy { $0.hasPrefix("作業を置かない時間 ") })
        #expect(call.localMemories.suffix(6).allSatisfy { $0.hasPrefix("版画実習の教材") })
        #expect(call.localMemories.allSatisfy { $0.utf16.count <= 300 })
        let encoded = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(call)) as? [String: Any])
        #expect(Set(encoded.keys) == ["now", "kind", "events", "localMemories", "rest", "supportsInterview"])
        #expect(encoded["localMemories"] as? [String] == call.localMemories)
    }

    @Test func startBodyCarriesEveryFieldOfTheDayInput() throws {
        let routine = LifeRoutine(breakfast: 420, lunch: 720, dinner: 1140, prepMinutes: 30)
        let day = DayInput(now: Date(timeIntervalSince1970: 1_800_000_000), events: [], routine: routine)

        let planBody = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(day)) as? [String: Any])
        let callBody = try #require(JSONSerialization.jsonObject(
            with: APIClient.encoder.encode(CallStartInput(kind: .manual, day: day, localMemories: ["メモ"]))) as? [String: Any])

        #expect(Set(planBody.keys).isSubset(of: Set(callBody.keys)))
        #expect(planBody.keys.contains("meals") && planBody.keys.contains("prepMinutes"))
        #expect(Set(callBody.keys).subtracting(planBody.keys) == ["kind", "localMemories", "supportsInterview"])
        #expect(callBody["kind"] as? String == "manual")
        #expect(callBody["prepMinutes"] as? Int == 30)
    }

    @MainActor @Test func onlyUpcomingTaskOnlyRulesReachCallMemoryAsTimes() throws {
        let now = try #require(Timestamp.parse("2026-12-07T09:00:00+09:00"))
        let store = try #require(SampleData.store())
        let weekly = LifeBlock.Schedule.weekly(weekdays: [2], startMinute: 570, endMinute: 600)
        let approved = LifeBlock(kind: .other, name: "端末だけの名前", blocksCalls: false, schedule: weekly)
        store.lifeBlocks = [approved, LifeBlock(kind: .other, name: "通話も避ける", schedule: weekly),
                            LifeBlock(kind: .other, name: "休息", schedule: .once(start: now, end: now.addingTimeInterval(1200))),
                            LifeBlock(kind: .other, blocksCalls: false, schedule: .weekly(weekdays: [2], startMinute: 420, endMinute: 480))]
        let call = store.callStartInput(kind: .morning, now: now)
        #expect(call.localMemories == ["作業を置かない時間 9:30から30分"])
        let json = String(decoding: try APIClient.encoder.encode(call), as: UTF8.self)
        for value in ["端末だけの名前", "通話も避ける", "休息", "title", "place", "location"] {
            #expect(!json.contains(value))
        }
        store.lifeBlocks.removeFirst()
        #expect(store.callStartInput(kind: .morning, now: now).localMemories.isEmpty)
    }

    @MainActor @Test func nextDayPrefixAndRemainingMinutesUseTheActualCallClock() throws {
        let now = try #require(Timestamp.parse("2026-12-07T23:00:00+09:00"))
        let store = try #require(SampleData.store())
        store.lifeBlocks = [LifeBlock(kind: .other, blocksCalls: false, schedule: .weekly(weekdays: [3], startMinute: 0, endMinute: 60))]
        #expect(store.callStartInput(kind: .manual, now: now).localMemories == ["作業を置かない時間 翌0:00から60分"])
        let after = now.addingTimeInterval(90 * 60)
        #expect(store.callStartInput(kind: .manual, now: after).localMemories == ["作業を置かない時間 0:30から30分"])
    }

    @Test func unsetOptionalDayFieldsAreNotSent() throws {
        let day = DayInput(now: .now, events: [])
        let body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(day)) as? [String: Any])

        for key in ["rest", "dayStart", "tiredAt", "lighterUntil", "declined"] { #expect(body[key] == nil) }
        #expect(body["offerRest"] == nil)
        #expect(body["sleep"] == nil)
        #expect(body["future"] == nil)
        #expect(body["meals"] == nil)
    }

    @MainActor @Test func onlyCallsWithCurrentConsentIncludeTodaysCalendarTitles() async throws {
        let now = try #require(Timestamp.parse("2026-12-15T13:00:00+09:00"))
        let tomorrow = try #require(LifeBlockSchedule.planWindow(now: now)).upperBound
        let calendar = [
            BusyInterval(start: now, end: now.addingTimeInterval(5400), title: "ゼミ"),
            BusyInterval(start: now, end: now.addingTimeInterval(600), title: "作業を置かない時間", noTaskOnly: true),
            BusyInterval(start: tomorrow, end: tomorrow.addingTimeInterval(3600), title: "翌日の予定"),
        ]
        let sample = try #require(SampleData.store(server: SampleServer(now: now)))
        var sources = sample.sources
        var authorized = true
        sources.calendarAvailable = { authorized }
        sources.events = { from, to in calendar.filter { $0.end > from && $0.start < to } }
        let store = Store(api: sample.api, database: sample.database, sources: sources)
        let me: MeResponse = try await store.api.get("/v1/me")
        store.profile = me.profile
        await store.calendarChanged(now: now)

        func body(_ input: some Encodable) throws -> [String: Any] {
            try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
        }
        func events(_ input: some Encodable) throws -> [[String: Any]] {
            try #require(body(input)["events"] as? [[String: Any]])
        }
        func call() -> CallStartInput { store.callStartInput(kind: .manual, now: now) }
        #expect(try events(call()).allSatisfy { $0["title"] == nil })
        store.profile?.aiConsentVersion = "ai-v1"
        store.profile?.aiConsentAt = Timestamp.format(now)
        #expect(try events(call()).allSatisfy { $0["title"] == nil })

        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)), now: now)
        let named = try events(call())
        #expect(named.compactMap { $0["title"] as? String } == ["ゼミ"])
        #expect(named.first?["title"] as? String == "ゼミ")
        #expect(named.contains { $0["noTaskOnly"] as? Bool == true && $0["title"] == nil })
        let future = try #require(body(call())["future"] as? [String: Any])
        let busy = try #require(future["busy"] as? [[String: Any]])
        #expect(!busy.isEmpty && busy.allSatisfy { $0["title"] == nil })
        #expect(try events(store.dayInput(now: now)).allSatisfy { $0["title"] == nil })

        authorized = false
        #expect(try events(call()).allSatisfy { $0["title"] == nil })
        authorized = true
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: false)), now: now)
        #expect(try events(call()).allSatisfy { $0["title"] == nil })
    }

    @Test func callTitlesFitTheServerLimitWithoutSplittingCharacters() throws {
        let now = try #require(Timestamp.parse("2026-12-15T13:00:00+09:00"))
        let title = String(repeating: "あ", count: 79)
        let events = ["いろ", "𠮷野"].map { BusyInterval(start: now, end: now.addingTimeInterval(600), title: title + $0) }
        let day = DayInput(now: now, events: events, callTitleWindow: LifeBlockSchedule.planWindow(now: now))
        #expect(day.events.compactMap(\.title) == [title + "い", title])
    }

    @MainActor @Test func planAndUnconsentedCallKeepSleepReadingsAndEventTitlesOnDevice() throws {
        let now = try #require(Timestamp.parse("2026-12-15T10:00:00+09:00"))
        let event = BusyInterval(start: now, end: now.addingTimeInterval(1200), title: "架空の予定")
        let store = try #require(SampleData.store())
        store.metrics = [DailyMetrics(day: "2026-12-15", sleepMinutes: 390, sleepStart: now.addingTimeInterval(-36_000),
                                      sleepEnd: now.addingTimeInterval(-9_000), hrv: 33, restingHeartRate: 65)]
        let input = store.dayInput(now: now)
        #expect(input.offerRest == true)
        let encoded = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
        #expect(Set(encoded.keys) == ["now", "events", "offerRest", "rest", "dayStart"])
        #expect(encoded["rest"] as? String == "unknown")
        #expect(encoded["dayStart"] as? String == "2026-12-14T22:30:00Z")
        let day = DayInput(now: now, events: [event], offerRest: input.offerRest == true)
        let call = CallStartInput(kind: .morning, day: day, localMemories: [])
        for bytes in try [APIClient.encoder.encode(day), APIClient.encoder.encode(call)] {
            let object = try #require(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
            #expect(object["offerRest"] as? Bool == true)
            #expect(Set(object.keys).isSubset(of: ["now", "kind", "events", "offerRest", "localMemories", "supportsInterview"]))
            let events = try #require(object["events"] as? [[String: String]])
            #expect(events.count == 1 && Set(events[0].keys) == ["start", "end"])
        }
        for invalid in [-1.0, 451.0, .nan, .infinity] {
            store.metrics[0].sleepMinutes = invalid
            #expect(store.dayInput(now: now).offerRest == nil)
        }
        store.metrics[0].sleepMinutes = 391
        #expect(store.dayInput(now: now).offerRest == nil)
        store.metrics[0].sleepMinutes = 370
        #expect(store.dayInput(now: now.addingTimeInterval(86_400)).offerRest == nil)
        #expect(store.dayInput(now: now.addingTimeInterval(-10_800)).offerRest == nil)
    }
}
