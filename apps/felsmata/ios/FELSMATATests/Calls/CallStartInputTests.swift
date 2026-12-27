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
        let kinds: [CallKind] = [.morning, .evening, .checkin, .nudge, .manual, .intake]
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
        #expect(Set(encoded.keys) == ["now", "kind", "events", "localMemories", "rest", "supportsCallBrain", "supportsTaskDecisions", "capacity"])
        #expect(encoded["capacity"] as? [String: Int] == ["version": 1])
        #expect(encoded["supportsCallBrain"] as? Bool == true)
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
        #expect(Set(callBody.keys).subtracting(planBody.keys) == ["kind", "localMemories", "supportsCallBrain", "supportsTaskDecisions"])
        #expect(callBody["kind"] as? String == "manual")
        #expect(callBody["prepMinutes"] as? Int == 30)
    }

    @Test(arguments: [CallKind.morning, .evening, .checkin, .nudge, .manual, .intake])
    func everyKindOfCallSaysTheReviewCanDecideCandidates(kind: CallKind) throws {
        let input = CallStartInput(kind: kind, day: DayInput(now: .now, events: []), localMemories: [])
        let body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
        #expect(body["kind"] as? String == kind.rawValue)
        #expect(body["supportsTaskDecisions"] as? Bool == true)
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

        for key in ["rest", "dayStart", "tiredAt", "lighterUntil", "declined", "capacity"] { #expect(body[key] == nil) }
        #expect(body["offerRest"] == nil)
        #expect(body["sleep"] == nil)
        #expect(body["future"] == nil)
        #expect(body["meals"] == nil)
    }

    @MainActor @Test func answeringAPlanQuestionOmitsCapacityEvenAfterReportingAFeeling() async throws {
        let server = SampleServer(now: SampleScene.norecord.now(), scene: .norecord)
        let sample = try #require(SampleData.store(server: server, scene: .norecord))
        var api = sample.api
        let path = "/v1/questions/\(SamplePlanner.question)/answer"
        api.transport = { request in
            if request.url?.path == path {
                let data = try #require(request.httpBody)
                let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
                #expect(Set(body.keys) == ["optionId", "day"])
                let day = try #require(body["day"] as? [String: Any])
                #expect(day["capacity"] == nil)
            }
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        let question = try #require(store.question)
        let now = store.sources.now()
        store.replies.feel(.good, now: now)
        for data in try [APIClient.encoder.encode(store.dayInput(now: now)),
                         APIClient.encoder.encode(store.callStartInput(kind: .manual, now: now))] {
            let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
            let capacity = try #require(body["capacity"] as? [String: Any])
            #expect(capacity["subjective"] as? [String: String] == ["level": "good", "at": Timestamp.format(now)])
        }
        await store.answer(question, with: try #require(question.options.last))
        #expect(await server.requests.contains("POST \(path)"))
        #expect(!store.replies.answerFailed && store.question == nil)
    }

    @MainActor @Test func onlyConsentedCallsCarryCalendarTitlesAndThePlanNeverDoes() async throws {
        let now = try #require(Timestamp.parse("2026-12-15T13:00:00+09:00"))
        let tomorrow = try #require(LifeBlockSchedule.planWindow(now: now)).upperBound
        let calendar = [
            BusyInterval(start: now, end: now.addingTimeInterval(5400), title: "架空のゼミ・端末限定"),
            BusyInterval(start: now, end: now.addingTimeInterval(600), title: "端末だけの時間帯", noTaskOnly: true),
            BusyInterval(start: tomorrow, end: tomorrow.addingTimeInterval(3600), title: "翌日の予定"),
        ]
        let titles = [["start": Timestamp.format(now), "title": calendar[0].title], ["start": Timestamp.format(tomorrow), "title": calendar[2].title]]
        let sample = try #require(SampleData.store(server: SampleServer(now: now)))
        var sources = sample.sources
        var authorized = true
        sources.calendarAvailable = { authorized }
        sources.events = { from, to in calendar.filter { $0.end > from && $0.start < to } }
        let store = Store(api: sample.api, database: sample.database, sources: sources)
        let me: MeResponse = try await store.api.get("/v1/me")
        store.profile = me.profile
        let memory = "架空のゼミでは先に図を用意する"
        try MemoryIndex(database: store.database, embedder: BigramEmbedder()).remember([memory], at: now)
        await store.calendarChanged(now: now)

        func check(_ input: some Encodable, sends expected: [[String: String]]? = nil) throws {
            var body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
            #expect(body.removeValue(forKey: "eventTitles") as? [[String: String]] == expected)
            let rest = String(decoding: try JSONSerialization.data(withJSONObject: body, options: .withoutEscapingSlashes), as: UTF8.self)
            for event in calendar { #expect(!rest.contains(event.title)) }
            let events = try #require(body["events"] as? [[String: Any]])
            #expect(events.allSatisfy { $0["title"] == nil })
            #expect(events.first?["start"] as? String == Timestamp.format(now))
            #expect(events.first?["end"] as? String == Timestamp.format(calendar[0].end))
            #expect(events.contains { $0["noTaskOnly"] as? Bool == true })
            let future = try #require(body["future"] as? [String: Any])
            #expect(future["calendarChecked"] as? Bool == true)
            let busy = try #require(future["busy"] as? [[String: String]])
            #expect(busy == [["start": Timestamp.format(tomorrow), "end": Timestamp.format(calendar[2].end)]])
        }
        func call() -> CallStartInput { store.callStartInput(kind: .manual, now: now) }
        try check(call())
        for previous in ["ai-v1", "ai-v2"] {
            store.profile?.aiConsentVersion = previous
            store.profile?.aiConsentAt = Timestamp.format(now)
            try check(call())
        }

        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)), now: now)
        #expect(store.profile?.allowsAdditionalAI == true)
        #expect(store.events.first?.title == calendar[0].title)
        #expect(call().localMemories == [memory])
        try check(store.dayInput(now: now))
        for kind in [CallKind.manual, .morning, .evening, .checkin, .nudge, .intake] {
            try check(store.callStartInput(kind: kind, now: now), sends: titles)
        }

        authorized = false
        func checkUnlinked(_ input: some Encodable) throws {
            let data = try APIClient.encoder.encode(input)
            let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
            let future = try #require(body["future"] as? [String: Any])
            #expect(future["calendarChecked"] as? Bool == false)
            #expect((future["busy"] as? [[String: Any]])?.isEmpty == true)
            #expect((body["events"] as? [[String: Any]])?.isEmpty == true)
            #expect(body["eventTitles"] == nil)
            #expect(!String(decoding: data, as: UTF8.self).contains(Timestamp.format(calendar[2].end)))
        }
        try checkUnlinked(call())
        try checkUnlinked(store.dayInput(now: now))
        store.refreshFutureBusy(now: now)
        try checkUnlinked(call())
        authorized = true
        #expect(store.dayInput(now: now).future?.calendarChecked == false)
        store.refreshFutureBusy(now: now)
        try check(call(), sends: titles)
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: false)), now: now)
        try check(call())
    }

    @MainActor @Test func futureCalendarMustBeReadEvenWhenEmptyAndManualBlocksSurviveDisconnection() throws {
        let now = try #require(Timestamp.parse("2026-12-15T13:00:00+09:00"))
        let sample = try #require(SampleData.store(server: SampleServer(now: now)))
        var sources = sample.sources
        var authorized = true
        sources.calendarAvailable = { authorized }
        sources.events = { _, _ in [] }
        let store = Store(api: sample.api, database: sample.database, sources: sources)
        store.refreshFutureBusy(now: now)
        let before = try #require(store.dayInput(now: now).future)
        #expect(before.calendarChecked == true)
        #expect(before.busy.isEmpty)
        let start = FutureBusy.window(now: now).lowerBound.addingTimeInterval(4 * 3600)
        let end = start.addingTimeInterval(1800)
        store.lifeBlocks = [LifeBlock(kind: .other, name: "アプリの予約", schedule: .once(start: start, end: end))]
        authorized = false
        let after = try #require(store.dayInput(now: now).future)
        #expect(after.calendarChecked == false)
        #expect(after.through == before.through)
        #expect(after.busy == [FutureBusyInterval(start: start, end: end, noTaskOnly: true)])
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
        let allowed: Set<String> = ["now", "events", "offerRest", "rest", "dayStart", "omitCondition", "capacity"]
        #expect(Set(encoded.keys) == allowed)
        #expect(encoded["omitCondition"] as? Bool == true)
        let request = store.callStartInput(kind: .manual, now: now)
        let body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(request)) as? [String: Any])
        #expect(Set(body.keys) == allowed.union(["kind", "localMemories", "supportsCallBrain", "supportsTaskDecisions"]))
        #expect(body["omitCondition"] as? Bool == true)
        for payload in [encoded, body] {
            let capacity = try #require(payload["capacity"] as? [String: Any])
            #expect(Set(capacity.keys) == ["version", "sleep"])
            #expect(capacity["version"] as? Int == 1)
            #expect(capacity["sleep"] as? [String: Int] == ["lastNight": 40, "debt": 60, "nights": 0])
        }
        #expect((body["localMemories"] as? [String])?.isEmpty == true)
        #expect(encoded["rest"] as? String == "unknown")
        #expect(encoded["dayStart"] as? String == "2026-12-14T22:30:00Z")
        let day = DayInput(now: now, events: [event], offerRest: input.offerRest == true)
        let call = CallStartInput(kind: .morning, day: day, localMemories: [])
        for bytes in try [APIClient.encoder.encode(day), APIClient.encoder.encode(call)] {
            let object = try #require(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
            #expect(object["offerRest"] as? Bool == true)
            #expect(Set(object.keys).isSubset(of: ["now", "kind", "events", "offerRest", "localMemories", "supportsCallBrain", "supportsTaskDecisions"]))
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
