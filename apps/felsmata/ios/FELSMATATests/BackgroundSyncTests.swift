import Foundation
import Testing
import UIKit
@testable import FELSMATA

struct ScheduleContextTests {
    private let calendar = Timestamp.planCalendar
    private let sunday = Timestamp.date(day: "2026-12-13", calendar: Timestamp.planCalendar) ?? .distantPast
    private let profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                     wakeMinutes: 420, morningCallMinutes: 480, metricSources: MetricSources())

    private func morning(_ daysAgo: Int, _ minutes: Int) -> DailyMetrics {
        let end = sunday.addingTimeInterval(TimeInterval(minutes * 60 - daysAgo * 86_400))
        return DailyMetrics(day: Timestamp.day(end, calendar: calendar), sleepEnd: end)
    }

    @Test func weekdayMediansRequireThreeDistinctRecentDaysAndRoundToQuarters() {
        let rows = [
            morning(0, 451), morning(7, 420), morning(14, 650),
            morning(6, 510), morning(13, 470), morning(20, 445), morning(55, 300),
            morning(5, 600), morning(12, 630), morning(12, 657), morning(61, 630),
            morning(-4, 360), morning(3, 360), morning(10, 360), morning(17, 360),
            morning(1, 1439), morning(8, 1435), morning(15, 1350), DailyMetrics(day: "2026-12-09"),
        ]
        let now = sunday.addingTimeInterval(12 * 3600)
        let result = CallPlanner.wakeMinutesByWeekday(rows, fallback: 424, now: now, calendar: calendar)
        #expect(result == [450, 465, 420, 420, 360, 420, 0])
        #expect(CallPlanner.wakeMinutesByWeekday([], fallback: 420, now: now, calendar: calendar) == Array(repeating: 420, count: 7))
    }

    @Test func olderAndFutureMeasurementsCannotSupplyTheThirdDay() {
        let rows = [morning(0, 540), morning(7, 540), morning(56, 540), morning(-7, 540)]
        let result = CallPlanner.wakeMinutesByWeekday(rows, fallback: 420, now: sunday.addingTimeInterval(12 * 3600), calendar: calendar)
        #expect(result[0] == 420)
    }

    private func json(profile: ProfileDTO, reading: PlaceReading?) throws -> [String: Any] {
        let rules = CallPlanner.rules(profile: profile, events: [], now: sunday, timing: CallTiming(), currentPlace: reading, calendar: calendar)
        let data = try APIClient.encoder.encode(rules)
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func absentAndOldConsentExcludePlaceAndSetFalse() throws {
        let reading = PlaceReading(label: .home, measuredAt: sunday)
        var previous = profile
        previous.aiConsentVersion = "ai-v1"
        previous.aiConsentAt = Timestamp.format(sunday)
        var missingDate = profile
        missingDate.aiConsentVersion = "ai-v2"
        for me in [profile, previous, missingDate] {
            let body = try json(profile: me, reading: reading)
            #expect(body["aiConsent"] as? Bool == false)
            #expect(body["place"] == nil)
        }
    }

    @Test(arguments: [(PlaceLabel.home, "home"), (.work, "work"), (.away, "away")])
    func consentSharesOnlyTheCurrentLabelAndObservationTime(label: PlaceLabel, expected: String) throws {
        var me = profile
        me.aiConsentVersion = "ai-v2"
        me.aiConsentAt = Timestamp.format(sunday)
        let measured = sunday.addingTimeInterval(-300)
        let body = try json(profile: me, reading: PlaceReading(label: label, measuredAt: measured))
        #expect(body["aiConsent"] as? Bool == true)
        #expect(body["place"] as? [String: String] == ["label": expected, "observedAt": Timestamp.format(measured)])
        let stale = sunday.addingTimeInterval(-8 * 3600)
        #expect(try json(profile: me, reading: nil)["place"] == nil)
        #expect(try json(profile: me, reading: PlaceReading(label: label, measuredAt: stale))["place"] == nil)
        let region = try json(profile: me, reading: PlaceReading(label: label, measuredAt: stale, untilExit: true))
        #expect(region["place"] as? [String: String] == ["label": expected, "observedAt": Timestamp.format(sunday)])
    }

    @Test func refreshRequestsArePeriodicAndIncludeAnHourBeforeMorning() {
        let three = sunday.addingTimeInterval(3 * 3600)
        let five = sunday.addingTimeInterval(5 * 3600)
        let seven = sunday.addingTimeInterval(7 * 3600)
        #expect(ScheduleRefresh.next(after: sunday, profile: profile, calendar: calendar) == sunday.addingTimeInterval(4 * 3600))
        #expect(ScheduleRefresh.next(after: five, profile: profile, calendar: calendar) == seven)
        #expect(ScheduleRefresh.next(after: seven, profile: profile, calendar: calendar) == seven.addingTimeInterval(4 * 3600))
        #expect(ScheduleRefresh.next(after: three, profile: nil, calendar: calendar) == five)
        let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]
        let ids = Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String]
        #expect(modes?.contains("remote-notification") == true)
        #expect(modes?.contains("fetch") == true)
        #expect(ids?.contains(ScheduleRefresh.identifier) == true)
    }
}

private actor ScheduleTransport {
    let server = SampleServer()
    private(set) var bodies: [Data] = []
    private(set) var plans: [Data] = []
    private(set) var devices: [URLRequest] = []
    private let waitForProfile: @Sendable () async -> Void
    private let beforePlan: @Sendable () async throws -> Void

    init(waitForProfile: @escaping @Sendable () async -> Void = {}, beforePlan: @escaping @Sendable () async throws -> Void = {}) {
        self.waitForProfile = waitForProfile
        self.beforePlan = beforePlan
    }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.httpMethod == "GET", request.url?.path == "/v1/me" { await waitForProfile() }
        if request.httpMethod == "POST", request.url?.path == "/v1/plan/today" {
            plans.append(try #require(request.httpBody))
            try await beforePlan()
        }
        if request.httpMethod == "PUT", request.url?.path == "/v1/calls/schedule" {
            bodies.append(try #require(request.httpBody))
        }
        if request.url?.path.hasPrefix("/v1/devices/") == true { devices.append(request) }
        return try await server.respond(to: request)
    }
}

@MainActor
struct BackgroundSyncTests {
    private func store(_ transport: ScheduleTransport, events: @escaping (Date, Date) -> [BusyInterval] = { _, _ in [] },
                       place: @escaping @MainActor () -> PlaceReading? = { nil }) throws -> Store {
        let url = try #require(URL(string: "https://sample.invalid"))
        let api = APIClient(baseURL: url, accessToken: { "sample" }, transport: { try await transport.respond(to: $0) })
        let sources = DeviceSources(healthMetrics: { _ in
            Issue.record("バックグラウンドで健康の読み取りが呼ばれた")
            return []
        }, events: events, currentPlace: place, cycleStarts: { _ in
            Issue.record("バックグラウンドで周期の読み取りが呼ばれた")
            return []
        })
        return Store(api: api, database: try LocalDatabase(path: nil), sources: sources)
    }

    @Test func coldAndWarmSyncRefreshTasksAndPlanWithoutReadingHealthOrSendingTitles() async throws {
        let calendar = Calendar.current
        let day = calendar.startOfDay(for: Date.now)
        let now = day.addingTimeInterval(12 * 3600)
        let transport = ScheduleTransport()
        var events = [BusyInterval(start: now, end: now.addingTimeInterval(3600), title: "端末の予定")]
        var ranges: [Range<Date>] = []
        let subject = try store(transport, events: { from, to in
            ranges.append(from..<to)
            return events.filter { $0.end > from && $0.start < to }
        })
        let block = LifeBlock(kind: .other, name: "端末の時間帯", schedule: .once(start: now, end: now.addingTimeInterval(600)))
        try subject.database.save(block)
        let rows = try [7, 14, 21].map { offset in
            let morning = try #require(calendar.date(byAdding: .day, value: -offset, to: day))
            return DailyMetrics(day: Timestamp.day(morning), sleepEnd: morning.addingTimeInterval(8 * 3600), hrv: 35)
        }
        try subject.database.save(rows)
        #expect(await BackgroundSync.run(now: now) { subject } == .newData)
        #expect(!subject.openTasks.isEmpty && subject.plan != nil)
        #expect(subject.plan?.events.first?.title == events.first?.title)
        let callRange = now.addingTimeInterval(-EventEnd.callDelay)..<now.addingTimeInterval(7 * 86_400)
        #expect(ranges.contains(callRange))
        #expect(ranges.contains(FutureBusy.window(now: now)))
        let data = try #require(await transport.plans.first)
        let plan = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let busy = try #require(plan["events"] as? [[String: Any]])
        #expect(!busy.isEmpty && busy.allSatisfy { $0["title"] == nil })
        #expect(plan["sleep"] == nil && plan["place"] == nil)
        #expect(!String(decoding: data, as: UTF8.self).contains(block.name))
        events = []
        #expect(await BackgroundSync.run(now: now) { subject } == .newData)
        #expect(!subject.isLoaded)
        let refresh = ["GET /v1/tasks", "POST /v1/plan/today", "PUT /v1/calls/schedule"]
        #expect(await transport.server.requests.sorted() == (["GET /v1/me"] + refresh + refresh).sorted())
        let sent = await transport.bodies
        let firstBody = try #require(sent.first)
        let lastBody = try #require(sent.last)
        let first = try #require(JSONSerialization.jsonObject(with: firstBody) as? [String: Any])
        let last = try #require(JSONSerialization.jsonObject(with: lastBody) as? [String: Any])
        let weekday = calendar.component(.weekday, from: now) - 1
        let wake = try #require(first["wakeMinutesByWeekday"] as? [Int])
        #expect(wake[weekday] == 480)
        #expect(wake[(weekday + 1) % 7] == 450)
        #expect(first["morningMinutes"] as? Int == 480)
        #expect(first["busy"] as? [[String: String]] == [["start": Timestamp.format(now), "end": Timestamp.format(now.addingTimeInterval(3600))]])
        #expect(first["avoidCalls"] as? [[String: String]] == [["start": Timestamp.format(now), "end": Timestamp.format(now.addingTimeInterval(600))]])
        #expect(last["busy"] as? [[String: String]] == [])
        #expect(Set(first.keys) == ["timeZone", "morningMinutes", "eveningMinutes", "bedtimeMinutes", "busy", "avoidCalls",
                                   "checkinAfter", "wakeMinutesByWeekday", "aiConsent"])
    }

    @Test func coldSyncKeepsTheNightAlreadyJudgedToday() async throws {
        let now = Calendar.current.startOfDay(for: .now).addingTimeInterval(12 * 3600)
        let transport = ScheduleTransport()
        let subject = try store(transport)
        try subject.database.save((0...7).map { offset in
            let night = now.addingTimeInterval(TimeInterval(-offset * 86_400))
            return DailyMetrics(day: Timestamp.planDay(night), sleepMinutes: offset == 0 ? 240 : 450)
        })
        #expect(await BackgroundSync.run(now: now) { subject } == .newData)
        let data = try #require(await transport.plans.first)
        let plan = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(plan["rest"] as? String == "very_short")
        #expect(!String(decoding: data, as: UTF8.self).contains("240"))
    }

    @Test func consentChangeReplacesTheScheduleAndRevocationOmitsThePlace() async throws {
        let transport = ScheduleTransport()
        let point = PlaceReading(label: .work, measuredAt: Date.now.addingTimeInterval(-60))
        let subject = try store(transport, place: { point })
        try await subject.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        try await subject.update(ProfilePatch(aiConsent: AIConsent(enabled: false)))
        let sent = try await transport.bodies.map { data in
            try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        #expect(sent.count == 2)
        #expect(sent.first?["aiConsent"] as? Bool == true)
        #expect(sent.first?["place"] as? [String: String] == ["label": "work", "observedAt": Timestamp.format(point.measuredAt)])
        #expect(sent.last?["aiConsent"] as? Bool == false)
        #expect(sent.last?["place"] == nil)
    }

    @Test func locationUnavailableBeforeUploadRemovesOnlyThePlace() async throws {
        let transport = ScheduleTransport()
        let now = Date.now
        var reading: PlaceReading? = PlaceReading(label: .home, measuredAt: now)
        let subject = try store(transport, place: {
            defer { reading = nil }
            return reading
        })
        let _: MeResponse = try await subject.api.send("PUT", "/v1/me", ProfilePatch(aiConsent: AIConsent(enabled: true)))
        #expect(await BackgroundSync.run(now: now) { subject } == .newData)
        let data = try #require(await transport.bodies.last)
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body["place"] == nil)
        #expect(body["aiConsent"] as? Bool == true)
        #expect((body["wakeMinutesByWeekday"] as? [Int])?.count == 7)
    }

    @Test func expiredRestoreAndSignedOutSessionDoNotSend() async throws {
        let model = AppModel(config: AppConfig(info: [:]))
        let expired = await BackgroundSync.run(limit: .milliseconds(20)) { await model.readyStore() }
        #expect(expired == .failed)
        await model.auth.restore()
        await model.openStore()
        #expect(await model.syncSchedule() == .noData)
        let transport = ScheduleTransport()
        let stopped = try store(transport)
        stopped.schedulingStopped = true
        #expect(await BackgroundSync.run { stopped } == .noData)
        #expect(await transport.server.requests.isEmpty)
    }

    @Test(.timeLimit(.minutes(1))) func expirationStopsWaitingForWatchAfterScheduling() async throws {
        let subject = try store(ScheduleTransport())
        let started = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        defer { release.continuation.finish() }
        var resumed = 0
        let work = Task {
            await BackgroundSync.run(resumeRecordings: {
                resumed += 1
                started.continuation.finish()
                for await _ in release.stream {}
            }) { subject }
        }
        for await _ in started.stream {}
        #expect(subject.plan != nil)
        work.cancel()
        #expect(await work.value == .failed)
        subject.schedulingStopped = true
        let stopped = await BackgroundSync.run(resumeRecordings: { resumed += 1 }) { subject }
        #expect(stopped == .noData)
        #expect(resumed == 1)
    }

    @Test func offlineProfileDoesNotReplaceRules() async throws {
        let transport = ScheduleTransport()
        await transport.server.disconnect()
        let subject = try store(transport)
        #expect(await BackgroundSync.run { subject } == .failed)
        #expect(await transport.server.requests == ["GET /v1/me"])
    }

    @Test(.timeLimit(.minutes(1))) func twoChangesDuringRestoreFetchTheProfileOnceAndKeepTheLastPlace() async throws {
        let loading = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let queued = AsyncStream<Void>.makeStream()
        let transport = ScheduleTransport(waitForProfile: {
            loading.continuation.finish()
            for await _ in release.stream {}
        })
        let now = Date.now
        var reading = PlaceReading(label: .work, measuredAt: now)
        let subject = try store(transport, place: { reading })
        let _: MeResponse = try await subject.api.send("PUT", "/v1/me", ProfilePatch(aiConsent: AIConsent(enabled: true)))
        let first = Task { await BackgroundSync.run(now: now) { subject } }
        for await _ in loading.stream {}
        let later = now.addingTimeInterval(10)
        let second = Task {
            await BackgroundSync.run(now: later) {
                reading = PlaceReading(label: .home, measuredAt: later)
                queued.continuation.finish()
                return subject
            }
        }
        for await _ in queued.stream {}
        release.continuation.finish()
        #expect(await first.value == .newData)
        #expect(await second.value == .newData)
        let requests = await transport.server.requests
        #expect(requests.filter { $0 == "GET /v1/me" }.count == 1)
        let last = try #require(await transport.bodies.last)
        let body = try #require(JSONSerialization.jsonObject(with: last) as? [String: Any])
        #expect(body["place"] as? [String: String] == ["label": "home", "observedAt": Timestamp.format(later)])
    }

    @Test(.timeLimit(.minutes(1))) func cancellationDuringProfileFetchDoesNotSendLateRules() async throws {
        let loading = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let transport = ScheduleTransport(waitForProfile: {
            loading.continuation.finish()
            for await _ in release.stream {}
        })
        let subject = try store(transport)
        let work = Task { await BackgroundSync.run { subject } }
        for await _ in loading.stream {}
        work.cancel()
        #expect(await work.value == .failed)
        release.continuation.finish()
        _ = await subject.callScheduleWrite?.value
        #expect(await transport.bodies.isEmpty)
        #expect(subject.profile == nil)
    }

    @Test func planFailureLeavesExistingPlanAndStillWritesCalls() async throws {
        let transport = ScheduleTransport(beforePlan: { throw APIClient.Failure.offline })
        let subject = try store(transport)
        let original = DayPlanDTO(date: "2026-12-20", level: "steady", blocks: [], events: [],
                                  windDownAt: .now, bedtimeAt: .now, sleepDebtMinutes: 0)
        subject.plan = original
        #expect(await BackgroundSync.run { subject } == .failed)
        #expect(subject.plan == original)
        #expect(await transport.bodies.count == 1)
        #expect(!subject.isLoaded)
    }

    @Test(.timeLimit(.minutes(1))) func expiredPlanDoesNotReplaceTaskListAfterTheDeadline() async throws {
        let loading = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let transport = ScheduleTransport(beforePlan: {
            loading.continuation.finish()
            for await _ in release.stream {}
        })
        let subject = try store(transport)
        let work = Task { await BackgroundSync.run { subject } }
        for await _ in loading.stream {}
        work.cancel()
        #expect(await work.value == .failed)
        release.continuation.finish()
        _ = await subject.callScheduleWrite?.value
        #expect(subject.plan == nil && subject.tasks.isEmpty)
    }

    @Test(.timeLimit(.minutes(1))) func foregroundEditWinsOverOlderBackgroundTasks() async throws {
        let loading = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let transport = ScheduleTransport(beforePlan: {
            loading.continuation.finish()
            for await _ in release.stream {}
        })
        let subject = try store(transport)
        let work = Task { await BackgroundSync.run { subject } }
        for await _ in loading.stream {}
        let local = TaskDTO(id: UUID(), title: "整理", goal: "", load: "normal", status: "open", source: "manual", createdAt: .now)
        subject.mergeTasks([local])
        release.continuation.finish()
        #expect(await work.value == .failed)
        #expect(subject.tasks.map(\.id) == [local.id])
        #expect(subject.plan == nil)
    }

    @Test func ordinaryAndVoipRegistrationAreIndependentAndUseTheBuildEnvironment() async throws {
        let transport = ScheduleTransport()
        let subject = try store(transport)
        let ordinary = DeviceRegistration(.push)
        let voip = DeviceRegistration(.voip)
        let value = Data([0, 10, 255]).pushToken
        #expect(value == "000aff")
        #expect(ordinary.update(value, store: nil, environment: .sandbox) == nil)
        await ordinary.register(store: subject, environment: .sandbox)?.value
        await voip.update("ca", store: subject, environment: .sandbox)?.value
        await ordinary.update(nil, store: subject, environment: .sandbox)?.value
        await voip.register(store: subject, environment: .sandbox)?.value
        let devices = await transport.devices
        #expect(devices.compactMap { $0.url?.path } == ["/v1/devices/push", "/v1/devices/voip", "/v1/devices/push"])
        #expect(devices.compactMap(\.httpMethod) == ["PUT", "PUT", "DELETE"])
        let bodies = try devices.map { try JSONDecoder().decode([String: String].self, from: #require($0.httpBody)) }
        let id = subject.callPrompts.deviceId.uuidString.lowercased()
        #expect(bodies == [["token": value, "environment": "sandbox"],
                           ["token": "ca", "environment": "sandbox", "deviceId": id], ["token": value]])
        #expect(ordinary.state == .unregistered)
    }
}
