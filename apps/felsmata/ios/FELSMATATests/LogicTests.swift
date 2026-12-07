import Foundation
import Testing
@testable import FELSMATA

private let tokyo: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
    return calendar
}()

private func at(_ hour: Int, _ minute: Int = 0, day: Int = 7) -> Date {
    tokyo.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)) ?? .distantPast
}

struct ConditionEstimatorTests {
    @Test func sleepScoreFollowsDurationAgainstNeed() {
        #expect(ConditionEstimator.sleepScore(today: DailyMetrics(day: "2026-12-07", sleepMinutes: 450), history: [], needMinutes: 450) == 100)
        #expect(ConditionEstimator.sleepScore(today: DailyMetrics(day: "2026-12-07", sleepMinutes: 225), history: [], needMinutes: 450) == 0)
        #expect(ConditionEstimator.sleepScore(today: DailyMetrics(day: "2026-12-07"), history: [], needMinutes: 450) == nil)
    }

    @Test func sleepDebtLowersTheScore() {
        let short = (1...7).map { DailyMetrics(day: "2026-11-\(10 + $0)", sleepMinutes: 330) }
        let enough = (1...7).map { DailyMetrics(day: "2026-11-\(10 + $0)", sleepMinutes: 450) }
        let today = DailyMetrics(day: "2026-12-07", sleepMinutes: 450)
        let withDebt = ConditionEstimator.sleepScore(today: today, history: short, needMinutes: 450) ?? 0
        let rested = ConditionEstimator.sleepScore(today: today, history: enough, needMinutes: 450) ?? 0
        #expect(withDebt < rested)
        #expect(rested == 100)
    }

    @Test func scheduleScoreDropsWhenTheDayIsPacked() {
        #expect(ConditionEstimator.scheduleScore(DailyMetrics(day: "d", fixedMinutes: 0, longestFreeMinutes: 600)) == 100)
        #expect(ConditionEstimator.scheduleScore(DailyMetrics(day: "d", fixedMinutes: 672, longestFreeMinutes: 20)) == 0)
        #expect(ConditionEstimator.scheduleScore(DailyMetrics(day: "d")) == nil)
    }

    @Test func recoveryIsComparedWithThePersonalBaseline() {
        let history = (1...28).map { DailyMetrics(day: "2026-11-\($0)", hrv: 50, restingHeartRate: 55) }
        let usual = ConditionEstimator.recoveryScore(today: DailyMetrics(day: "t", hrv: 50, restingHeartRate: 55), history: history)
        let strained = ConditionEstimator.recoveryScore(today: DailyMetrics(day: "t", hrv: 30, restingHeartRate: 65), history: history) ?? 100
        #expect(usual == 70)
        #expect(strained < 70)
        #expect(ConditionEstimator.recoveryScore(today: DailyMetrics(day: "t"), history: history) == nil)
    }

    @Test func levelIsRelativeOnceThereIsABaseline() {
        #expect(ConditionEstimator.level(score: 50, pastScores: []) == "low")
        #expect(ConditionEstimator.level(score: 60, pastScores: []) == "steady")
        #expect(ConditionEstimator.level(score: 80, pastScores: []) == "good")
        let highBaseline = Array(repeating: 80, count: 10)
        #expect(ConditionEstimator.level(score: 60, pastScores: highBaseline) == "low")
        #expect(ConditionEstimator.level(score: 80, pastScores: highBaseline) == "steady")
        #expect(ConditionEstimator.level(score: 90, pastScores: highBaseline) == "good")
    }

    @Test func noDataGivesNoEstimate() {
        #expect(ConditionEstimator.estimate(today: DailyMetrics(day: "t"), history: [], sleepNeedMinutes: 450) == nil)
    }
}

struct SleepAndScheduleTests {
    @Test func overlappingSleepRecordsAreCountedOnce() {
        let nights = SleepNights.summarize([
            SleepSegment(stage: .core, start: at(23, day: 6), end: at(7)),
            SleepSegment(stage: .core, start: at(0), end: at(6)),
            SleepSegment(stage: .deep, start: at(1), end: at(2)),
        ], calendar: tokyo)
        #expect(nights.count == 1)
        #expect(nights.first?.day == "2026-12-07")
        #expect(nights.first?.asleepMinutes == 480)
        #expect(nights.first?.deepMinutes == 60)
        #expect(nights.first?.remMinutes == nil)
    }

    @Test func shortNapsAreNotNights() {
        #expect(SleepNights.summarize([SleepSegment(stage: .core, start: at(14), end: at(14, 40))], calendar: tokyo).isEmpty)
    }

    @Test func scheduleLoadMergesOverlappingEvents() {
        let load = ScheduleLoad.measure(events: [
            BusyInterval(start: at(10), end: at(12), title: "a"),
            BusyInterval(start: at(11), end: at(13), title: "b"),
        ], awakeFrom: at(8), awakeTo: at(0, day: 8))
        #expect(load == ScheduleLoad(fixedMinutes: 180, freeMinutes: 780, longestFreeMinutes: 660, eventCount: 2))
    }
}

struct CallPlanningTests {
    private let profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 450,
                                     morningCallMinutes: 480, eveningCallMinutes: 1320, metricSources: MetricSources(), onboardedAt: nil)

    private func missed(hour: Int, count: Int, place: String? = nil) -> [CallOutcome] {
        (1...count).map { CallOutcome(id: nil, at: at(hour, day: $0), kind: "checkin", answered: false, place: place) }
    }

    @Test func checksInFiveMinutesAfterAnEvent() {
        let calls = CallPlanner.plan(profile: profile, events: [BusyInterval(start: at(10), end: at(11), title: "授業")],
                                     now: at(7), timing: CallTiming(), currentPlace: nil, calendar: tokyo)
        #expect(calls == [PlannedCall(at: at(8), kind: .morning), PlannedCall(at: at(11, 5), kind: .checkin),
                          PlannedCall(at: at(22), kind: .evening)])
    }

    @Test func skipsCheckInWhenAnotherEventFollows() {
        let events = [BusyInterval(start: at(10), end: at(11), title: "a"), BusyInterval(start: at(11, 10), end: at(12), title: "b")]
        let calls = CallPlanner.plan(profile: profile, events: events, now: at(7), timing: CallTiming(), currentPlace: nil, calendar: tokyo)
        #expect(calls.filter { $0.kind == .checkin }.map(\.at) == [at(12, 5)])
    }

    @Test func avoidsHoursThatAreRarelyAnswered() {
        let timing = CallTiming(outcomes: missed(hour: 11, count: 3), calendar: tokyo)
        let calls = CallPlanner.plan(profile: profile, events: [BusyInterval(start: at(10), end: at(11), title: "授業")],
                                     now: at(7), timing: timing, currentPlace: nil, calendar: tokyo)
        #expect(!calls.contains { $0.kind == .checkin })
    }

    @Test func twoMissesAreNotEnoughToAvoidAnHour() {
        let timing = CallTiming(outcomes: missed(hour: 11, count: 2), calendar: tokyo)
        #expect(timing.isLikelyAnswered(at: at(11, 5), calendar: tokyo))
    }

    @Test func holdsBackWhileInAPlaceWhereCallsAreMissed() {
        let place = CallTiming.placeKey(latitude: 35.6812, longitude: 139.7671)
        let timing = CallTiming(outcomes: missed(hour: 15, count: 3, place: place), calendar: tokyo)
        #expect(timing.shouldAvoid(place: place))
        #expect(!timing.shouldAvoid(place: "0.000,0.000"))
        let calls = CallPlanner.plan(profile: profile, events: [BusyInterval(start: at(7, 10), end: at(8, 30), title: "移動")],
                                     now: at(7), timing: timing, currentPlace: place, calendar: tokyo)
        #expect(!calls.contains { $0.kind == .checkin })
    }
}

struct TaskImportTests {
    @Test func googleTasksSkipCompletedAndBlank() {
        let page: [String: Any] = ["items": [
            ["title": " レポートを出す ", "status": "needsAction", "due": "2026-12-10T00:00:00.000Z"],
            ["title": "終わったもの", "status": "completed"],
            ["title": "   ", "status": "needsAction"],
        ]]
        let found = TaskImport.parseGoogleTasks(page)
        #expect(found.map(\.title) == ["レポートを出す"])
        #expect(found.first?.dueAt == Timestamp.parse("2026-12-10T00:00:00Z"))
    }

    @Test func notionPagesSkipDoneRows() {
        func page(_ title: String, extra: [String: [String: Any]] = [:]) -> [String: Any] {
            var properties: [String: [String: Any]] = ["Name": ["type": "title", "title": [["plain_text": title]]]]
            properties.merge(extra) { _, new in new }
            return ["properties": properties]
        }
        let result: [String: Any] = ["results": [
            page("資料を読む", extra: ["期限": ["type": "date", "date": ["start": "2026-12-09"]]]),
            page("済んだ行", extra: ["Done": ["type": "checkbox", "checkbox": true]]),
            page("完了の行", extra: ["Status": ["type": "status", "status": ["name": "Done"]]]),
        ]]
        let found = TaskImport.parseNotionPages(result)
        #expect(found.map(\.title) == ["資料を読む"])
        #expect(found.first?.dueAt != nil)
    }
}

struct MemoryIndexTests {
    @Test func findsTheClosestSentence() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["明日の発表資料のスライドを仕上げたい", "週末は実家に帰って犬の散歩をする", "短い"])
        try index.remember(["明日の発表資料のスライドを仕上げたい"])
        #expect(try index.all().count == 2)
        #expect(try index.search("発表資料のスライド").first == "明日の発表資料のスライドを仕上げたい")
    }

    @Test func forgetRemovesASentence() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["夜は23時までに作業を切り上げたい"])
        let id = try #require(try index.all().first?.id)
        try index.forget(id)
        #expect(try index.all().isEmpty)
    }
}

struct WireTests {
    @Test func metricSourcesUseSnakeCaseOnTheWire() throws {
        let json = Data(#"{"sleep":"oura","hrv":"apple","resting_heart_rate":"oura"}"#.utf8)
        let sources = try APIClient.decoder.decode(MetricSources.self, from: json)
        #expect(sources.restingHeartRate == "oura")
        #expect(sources.sleep == "oura")
        let encoded = String(decoding: try APIClient.encoder.encode(sources), as: UTF8.self)
        #expect(encoded.contains("resting_heart_rate"))
    }

    @Test func readsTheProfileRowAsTheServerSendsIt() throws {
        let json = Data(#"""
        {"profile":{"user_id":"0b9f6c0e-1a2b-4c3d-8e4f-5a6b7c8d9e0f","display_name":"","life_context":"",
        "bedtime_minutes":1440,"wake_minutes":450,"morning_call_minutes":null,"evening_call_minutes":null,
        "metric_sources":{"sleep":"oura","hrv":"apple","resting_heart_rate":"apple"},"onboarded_at":null},"categories":[]}
        """#.utf8)
        let me = try APIClient.decoder.decode(MeResponse.self, from: json)
        #expect(me.profile.bedtimeMinutes == 1440)
        #expect(me.profile.onboardedAt == nil)
        #expect(me.profile.metricSources.restingHeartRate == "apple")
    }

    @Test func failureNotesNameWhereItStopped() {
        #expect(APIClient.Failure.note(for: APIClient.Failure.server(status: 502, code: "database_error")) == "サーバー 502 database_error")
        #expect(APIClient.Failure.note(for: APIClient.Failure.signedOut) == "サインインの確認に失敗（401）")
        #expect(APIClient.Failure.note(for: APIClient.Failure.offline) == "通信できない")
    }

    @Test func timestampsAcceptFractionalSeconds() {
        #expect(Timestamp.parse("2026-12-07T01:02:03.456789+00:00") == Timestamp.parse("2026-12-07T01:02:03Z"))
        #expect(Timestamp.parse("なし") == nil)
    }
}

@MainActor
struct StoreTests {
    @Test func loadsTasksAndInboxFromTheServer() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        #expect(store.isLoaded)
        #expect(store.inbox.count == 2)
        #expect(store.tasks.count == 3)
        #expect(store.nowTask != nil)
        #expect(store.today?.score != nil)
    }

    @Test func chipCountsTrackTheLastStepAndExcludeInbox() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.tasks.first { $0.subs.count == 1 })
        let step = try #require(task.nextSub)
        func counts() -> [Int] {
            let listing = TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now)
            return TaskState.allCases.map { listing.count(for: $0) }
        }
        #expect(counts() == [2, 1, 0])
        store.toggle(sub: step.id, in: task.id)
        #expect(counts() == [1, 1, 1])
        let undo = try #require(store.toggle(sub: step.id, in: task.id))
        #expect(counts() == [2, 1, 0])
        await undo.value
        await store.load()
        #expect(store.task(task.id)?.nextSub == step)
        #expect(counts() == [2, 1, 0])
        #expect(store.inbox.count == 2)
    }

    @Test func rollsBackLastStepWhenThePatchAndReloadFail() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        #expect(store.isLoaded && !store.failed)
        let task = try #require(store.tasks.first { $0.subs.count == 1 })
        let step = try #require(task.nextSub)
        func completedCount() -> Int {
            TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now).count(for: .done)
        }
        let before = completedCount()
        await server.disconnect()

        let write = try #require(store.toggle(sub: step.id, in: task.id))
        #expect(store.task(task.id)?.isDone == true)
        #expect(completedCount() == before + 1)
        await write.value

        #expect(store.failed && store.failureNote == "通信できない")
        #expect(store.task(task.id)?.isDone == false)
        #expect(store.task(task.id)?.nextSub == step)
        #expect(completedCount() == before)
        let requests = await server.requests
        #expect(requests.contains("PATCH /v1/steps/\(step.id.uuidString.lowercased())"))
    }

    @Test func lastStepFinishedInFocusCanBeUndoneOnItsOriginalCard() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.tasks.first { $0.subs.count == 1 })
        func listing(retained: TaskListing.CardPosition? = nil) -> TaskListing {
            TaskListing(tasks: store.tasks, category: nil, state: task.state, now: .now, retained: retained)
        }
        let origin = try #require(listing().sections.compactMap { $0.position(of: task) }.first)
        store.startFocus(on: task.id)
        let focus = try #require(store.focus)
        #expect(listing(retained: origin).displayedCompletion == nil)
        let finish = try #require(store.toggle(sub: focus.subID, in: focus.taskID))
        await finish.value
        store.focus = nil
        let result = listing(retained: origin)
        #expect(result.displayedCompletion == origin)
        let section = try #require(result.sections.first { $0.kind == origin.kind })
        #expect(section.tasks.dropFirst(origin.index).first?.id == task.id)
        let undo = try #require(store.toggle(sub: focus.subID, in: focus.taskID))
        await undo.value
        #expect(store.task(task.id)?.isDone == false)
    }

    @Test func keepsTheReasonWhenTheFirstLoadFails() async throws {
        let store = try #require(SampleData.store(offline: true))
        await store.load()
        #expect(!store.isLoaded)
        #expect(store.failed)
        #expect(store.failureNote == "通信できない")
    }
}
