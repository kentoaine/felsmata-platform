import CallKit
import ElevenLabs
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

struct ActivationRefreshTests {
    @Test func sameDayRefreshRequiresMoreThanFiveMinutes() {
        let lastRefresh = at(12)
        let fiveMinutesLater = at(12, 5)
        #expect(!AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: fiveMinutesLater, calendar: tokyo))
        #expect(AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: fiveMinutesLater.addingTimeInterval(1), calendar: tokyo))
    }

    @Test func refreshesAcrossMidnightAfterFourMinutes() {
        #expect(AppModel.shouldRefreshOnActivation(lastRefresh: at(23, 58), now: at(0, 2, day: 8), calendar: tokyo))
    }

    @Test @MainActor func coalescesDayChangeAndActivationWhileRefreshing() async {
        let refresh = LifecycleRefresh()
        var starts = 0
        let midnight = at(0, day: 8)
        let later = midnight.addingTimeInterval(301)
        let first = refresh.start(.dayChanged, now: midnight) { starts += 1 }
        let second = refresh.start(.activation, now: later) { starts += 1 }
        #expect(first != nil && first == second)
        await second?.value
        #expect(starts == 1)
        await refresh.start(.dayChanged, now: midnight) { starts += 1 }?.value
        await refresh.start(.activation, now: later) { starts += 1 }?.value
        #expect(starts == 2)
    }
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

struct TimelineTests {
    private func plan(events: [BusyInterval] = [], blocks: [PlanBlock] = [], bedtime: Date = at(23, 30)) -> DayPlanDTO {
        DayPlanDTO(date: "2026-12-07", level: "steady", blocks: blocks, events: events,
                   windDownAt: at(22), bedtimeAt: bedtime, sleepDebtMinutes: 0)
    }

    private func block(_ kind: String, from start: Date, to end: Date) -> PlanBlock {
        PlanBlock(kind: kind, start: start.timeIntervalSince1970 * 1000, end: end.timeIntervalSince1970 * 1000,
                  taskId: nil, stepId: nil, title: kind)
    }

    @Test func dayRangeFollowsLocalMidnightsAcrossDST() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
        let start = try #require(Timestamp.parse("2026-03-08T08:00:00Z"))
        let end = try #require(Timestamp.parse("2026-03-09T07:00:00Z"))
        let day = Timeline.dayRange(containing: end.addingTimeInterval(-60), calendar: calendar)
        #expect(day == (start..<end))
    }

    @Test func eventsClipToTodayAtBothMidnights() {
        let day = Timeline.dayRange(containing: at(12), calendar: tokyo)
        #expect(day == (at(0)..<at(0, day: 8)))
        let midnight = BusyInterval(start: at(0), end: at(1), title: "当日開始")
        let meeting = BusyInterval(start: at(10), end: at(11), title: "打ち合わせ")
        let events = [
            BusyInterval(start: at(23, day: 6), end: at(0), title: "前日終了"),
            BusyInterval(start: at(23, day: 6), end: at(1), title: "前日から"),
            midnight, meeting,
            BusyInterval(start: at(23), end: at(1, day: 8), title: "翌日まで"),
            BusyInterval(start: at(0, day: 8), end: at(1, day: 8), title: "翌日開始"),
        ]
        #expect(Timeline.events(events, in: day) == [
            BusyInterval(start: at(0), end: at(1), title: "前日から"),
            midnight, meeting,
            BusyInterval(start: at(23), end: at(0, day: 8), title: "翌日まで"),
        ])
    }

    @Test func zeroDurationEventsUseTheirStartDay() {
        let day = Timeline.dayRange(containing: at(12), calendar: tokyo)
        let midnight = BusyInterval(start: at(0), end: at(0), title: "当日0時")
        let morning = BusyInterval(start: at(10), end: at(10), title: "当日10時")
        let tomorrow = BusyInterval(start: at(0, day: 8), end: at(0, day: 8), title: "翌日0時")
        #expect(Timeline.events([midnight, morning, tomorrow], in: day) == [midnight, morning])
    }

    @Test func slotsShowOnlyTodaysEventsAndBlocks() {
        let events = [
            BusyInterval(start: at(23, day: 6), end: at(1), title: "前日から"),
            BusyInterval(start: at(23), end: at(1, day: 8), title: "翌日まで"),
            BusyInterval(start: at(9, day: 8), end: at(10, day: 8), title: "明日の予定"),
        ]
        let blocks = [
            block("focus", from: at(10), to: at(10, 25)),
            block("rest", from: at(12), to: at(12, 15)),
            block("focus", from: at(10, day: 8), to: at(10, 25, day: 8)),
            block("rest", from: at(12, day: 8), to: at(12, 15, day: 8)),
        ]
        let slots = Timeline.slots(plan: plan(events: events, blocks: blocks), taskTitles: [:], now: at(0, 30), calendar: tokyo)
        #expect(slots == [
            Slot(time: "0:00", kind: .fixed, name: "前日から", state: .current),
            Slot(time: "10:00", kind: .task, name: "focus"),
            Slot(time: "12:00", kind: .rest, name: "休憩"),
            Slot(time: "23:00", kind: .fixed, name: "翌日まで"),
            Slot(time: "23:30", kind: .sleep, name: "就寝"),
        ])
    }

    @Test func slotsOmitFiveMinuteRestButKeepFiveMinuteFocus() {
        let blocks = [
            block("rest", from: at(23, 45, day: 6), to: at(0, 5)),
            block("focus", from: at(23, 55), to: at(0, 20, day: 8)),
        ]
        let slots = Timeline.slots(plan: plan(blocks: blocks, bedtime: at(0, day: 8)), taskTitles: [:], now: at(12), calendar: tokyo)
        #expect(slots == [
            Slot(time: "23:55", kind: .task, name: "focus"),
            Slot(time: "0:00", kind: .sleep, name: "就寝"),
        ])
    }

    @Test(arguments: [10, 15])
    func slotsShowOvernightRestWithAtLeastTenVisibleMinutes(_ minutes: Int) {
        let rest = block("rest", from: at(23, 50, day: 6), to: at(0, minutes))
        let slots = Timeline.slots(plan: plan(blocks: [rest]), taskTitles: [:], now: at(12), calendar: tokyo)
        #expect(slots.first == Slot(time: "0:00", kind: .rest, name: "休憩", state: .past))
    }

    @Test(arguments: [0, 1])
    func slotsEndWithThePlansOvernightBedtime(_ hour: Int) {
        let event = BusyInterval(start: at(23), end: at(23, 30), title: "夜の予定")
        let night = plan(events: [event], bedtime: at(hour, day: 8))
        let slots = Timeline.slots(plan: night, taskTitles: [:], now: at(22), calendar: tokyo)
        #expect(slots == [
            Slot(time: "23:00", kind: .fixed, name: "夜の予定"),
            Slot(time: "\(hour):00", kind: .sleep, name: "就寝"),
        ])
    }

    @Test func slotsClipTheSamePlanAgainAtMidnight() {
        let afternoon = BusyInterval(start: at(15), end: at(16), title: "午後の予定")
        let focus = block("focus", from: at(23, 45), to: at(0, 15, day: 8))
        let night = plan(events: [afternoon], blocks: [focus], bedtime: at(1, day: 8))
        let sleep = Slot(time: "1:00", kind: .sleep, name: "就寝")
        let beforeMidnight = Timeline.slots(plan: night, taskTitles: [:], now: at(23, 59), calendar: tokyo)
        #expect(beforeMidnight == [
            Slot(time: "15:00", kind: .fixed, name: "午後の予定", state: .past),
            Slot(time: "23:45", kind: .task, name: "focus", state: .current),
            sleep,
        ])
        let atMidnight = Timeline.slots(plan: night, taskTitles: [:], now: at(0, day: 8), calendar: tokyo)
        #expect(atMidnight == [Slot(time: "0:00", kind: .task, name: "focus", state: .current), sleep])
    }

    @Test func timelineKeepsExistingRowsOnlyForAnEmptyPlanFromAnotherDate() {
        let now = at(0, day: 8)
        let previousNight = plan(bedtime: at(23, 30))
        let empty = Timeline.slots(plan: previousNight, taskTitles: [:], now: now, calendar: tokyo)
        #expect(empty.isEmpty)
        #expect(!Timeline.shouldReplaceTimeline(with: empty, planDate: previousNight.date, now: now, calendar: tokyo))
        #expect(Timeline.shouldReplaceTimeline(with: empty, planDate: "2026-12-08", now: now, calendar: tokyo))

        let midnightBedtime = plan(bedtime: now)
        let slots = Timeline.slots(plan: midnightBedtime, taskTitles: [:], now: now, calendar: tokyo)
        #expect(slots == [Slot(time: "0:00", kind: .sleep, name: "就寝")])
        #expect(Timeline.shouldReplaceTimeline(with: slots, planDate: midnightBedtime.date, now: now, calendar: tokyo))
    }

    @Test func nextEventReturnsTheFirstFutureStartAcrossMidnight() {
        let now = at(23)
        let ongoing = BusyInterval(start: at(22, 45), end: at(23, 30), title: "進行中")
        let startingNow = BusyInterval(start: now, end: at(23, 45), title: "今開始")
        let afterMidnight = BusyInterval(start: at(0, 15, day: 8), end: at(1, day: 8), title: "明日未明")
        #expect(Timeline.nextEvent(in: [ongoing, startingNow], now: now) == nil)
        #expect(Timeline.nextEvent(in: [ongoing, startingNow, afterMidnight], now: now) == afterMidnight)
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
        #expect(APIClient.Failure.note(for: APIClient.Failure.signedOut(response: .invalidToken)) == "サインインの確認に失敗（401）")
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

    @Test func deniedMicrophoneStopsCallStartupAndRecordsElapsedTime() async throws {
        let store = try #require(SampleData.store())
        let session = CallSession(kind: .manual, store: store)
        await session.start { false }
        let failure = try #require(session.startFailure)
        #expect(session.phase == .failed)
        #expect(failure.reason == .micDenied)
        #expect(failure.stage == .microphone)
        #expect(failure.elapsedMilliseconds >= 0)
    }
}

struct CallFailureTests {
    @Test func microphoneDenialHasItsOwnMessage() {
        let failure = CallFailure.classify(CallFailure.micDenied, at: .microphone)
        #expect(failure.diagnosticCode == "mic_denied")
        #expect(failure.userMessage == "設定でマイクを許可してください")
        #expect(failure.httpStatus == nil)
        #expect(CallFailure.classify(APIClient.Failure.notConfigured, at: .api) == .unknown)
    }

    @Test func callKitDistinguishesTransactionAndAudioErrorNumbers() {
        let rejected = NSError(domain: CXErrorDomainRequestTransaction, code: 2)
        let failure = CallFailure.classify(rejected, at: .callKit)
        #expect(failure.kindCode == "callkit")
        #expect(failure.diagnosticCode == "callkit 2")
        #expect(failure.userMessage == nil)
        let audioFailure = NSError(domain: NSOSStatusErrorDomain, code: -50)
        let audio = CallFailure.classify(audioFailure, at: .callKit)
        #expect(audio.diagnosticCode == "callkit_audio -50")
        #expect(audio.userMessage == nil)
        let other = NSError(domain: NSCocoaErrorDomain, code: 2)
        #expect(CallFailure.classify(other, at: .callKit).diagnosticCode == "callkit")
    }

    @Test func signedOutIsDistinctFromUpstreamAuthentication() {
        let localFailure = CallFailure.classify(APIClient.Failure.signedOut(response: nil), at: .api)
        #expect(localFailure.diagnosticCode == "signed_out")
        #expect(localFailure.httpStatus == nil)
        #expect(localFailure.serverCode == nil)
        #expect(localFailure.userMessage == nil)
        for (status, code) in [(403, "forbidden"), (502, "database_unauthorized"), (502, "voice_service_error")] {
            let error = APIClient.Failure.server(status: status, code: code)
            let failure = CallFailure.classify(error, at: .api)
            #expect(failure.diagnosticCode == "api_\(status) \(code)")
            #expect(failure.httpStatus == status)
            #expect(failure.serverCode == code)
            #expect(failure.userMessage == nil)
        }
    }

    @Test func httpUnauthorizedRetainsOnlyRecognizedCodes() async throws {
        let url = try #require(URL(string: "https://example.invalid"))
        let response = try #require(HTTPURLResponse(url: url, statusCode: 401, httpVersion: nil, headerFields: nil))
        for responseCode in ["missing_token", "invalid_token", "unexpected response detail", ""] {
            let data = try JSONEncoder().encode(["error": responseCode])
            let api = APIClient(baseURL: url, accessToken: { "" }, transport: { _ in (data, response) })
            do {
                try await api.send("POST", "/v1/calls", [String: String]())
                Issue.record("HTTP 401 を受信したら発信を中断する")
            } catch {
                let failure = CallFailure.classify(error, at: .api)
                #expect(failure.diagnosticCode == "signed_out")
                #expect(failure.httpStatus == 401)
                let expected = ["missing_token", "invalid_token"].contains(responseCode) ? responseCode : nil
                #expect(failure.serverCode == expected)
            }
        }
    }

    @Test func unknownResponseTextDoesNotReachTheDiagnostic() {
        for text in ["", "unlisted", "unexpected response detail"] {
            let error = APIClient.Failure.server(status: 503, code: text)
            let failure = CallFailure.classify(error, at: .api)
            #expect(failure.diagnosticCode == "api_503")
            #expect(failure.serverCode == nil)
        }
    }

    @Test func offlineAndUnknownHaveDistinctMessages() {
        for error: Error in [APIClient.Failure.offline, URLError(.notConnectedToInternet)] {
            let offline = CallFailure.classify(error, at: .api)
            #expect(offline.diagnosticCode == "offline")
            #expect(offline.userMessage == "通信できませんでした")
        }
        let unknown = CallFailure.classify(CocoaError(.coderReadCorrupt), at: .api)
        #expect(unknown.diagnosticCode == "unknown")
        #expect(unknown.userMessage == nil)
    }

    @Test func onlyAgentReadinessTimeoutIsAVoiceTimeout() {
        let timeout = CallFailure.classify(ConversationError.agentTimeout, at: .voice)
        #expect(timeout.diagnosticCode == "voice_timeout")
        #expect(timeout.userMessage == nil)
        let failure = CallFailure.classify(ConversationError.connectionFailed("connection detail"), at: .voice)
        #expect(failure.diagnosticCode == "voice_connect")
        #expect(failure.userMessage == nil)
        #expect(CallFailure.classify(URLError(.timedOut), at: .voice) == .voiceConnect)
    }
}

struct AppConfigTests {
    struct Scenario {
        var supabaseURL: String? = "https://auth.example.invalid"
        var anonKey: String? = "test-anon-key"
        var apiURL: String? = "https://api.example.invalid"
        var googleID: String? = "test-client"
        var googleServerID: String? = "test-server-client"
        let apple: Bool
        let google: Bool
        var message: String? = nil
    }

    @Test(arguments: [
        Scenario(apple: true, google: true),
        Scenario(googleServerID: nil, apple: true, google: true),
        Scenario(googleID: nil, apple: true, google: false, message: "Googleの接続先が未設定です"),
        Scenario(supabaseURL: nil, apple: false, google: false, message: "Supabaseが未設定です"),
        Scenario(anonKey: nil, apple: false, google: false, message: "Supabaseが未設定です"),
        Scenario(apiURL: nil, apple: false, google: false, message: "APIが未設定です"),
        Scenario(supabaseURL: nil, anonKey: nil, apiURL: nil, googleID: nil, googleServerID: nil,
                 apple: false, google: false, message: "接続先が未設定です"),
        Scenario(googleID: "REPLACE_ME", apple: true, google: false, message: "Googleの接続先が未設定です"),
        Scenario(anonKey: "$(SUPABASE_ANON_KEY)", apple: false, google: false, message: "Supabaseが未設定です"),
        Scenario(apiURL: "https://REPLACE.example.invalid", apple: false, google: false, message: "APIが未設定です"),
        Scenario(googleID: "  ", apple: true, google: false, message: "Googleの接続先が未設定です"),
    ])
    func signInAvailability(_ scenario: Scenario) {
        let info: [String: String?] = [
            "SUPABASE_URL": scenario.supabaseURL,
            "SUPABASE_ANON_KEY": scenario.anonKey,
            "FELSMATA_API_URL": scenario.apiURL,
            "GIDClientID": scenario.googleID,
            "GIDServerClientID": scenario.googleServerID,
        ]
        let config = AppConfig(info: info.compactMapValues { $0 })

        #expect(config.canSignInWithApple == scenario.apple)
        #expect(config.canSignInWithGoogle == scenario.google)
        #expect(config.signInConfigurationMessage == scenario.message)
    }
}
