import Foundation
import Testing
@testable import FELSMATA

private actor RecoveryTransport {
    let server: SampleServer
    var failUpload = true
    var failPlan = true
    private(set) var uploads: [Data] = []
    private(set) var plans: [Data] = []

    init(_ server: SampleServer) { self.server = server }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if path.hasPrefix("/v1/condition/") {
            uploads.append(request.httpBody ?? Data())
            if failUpload {
                failUpload = false
                throw APIClient.Failure.offline
            }
        }
        if path == "/v1/plan/today" {
            plans.append(request.httpBody ?? Data())
            if failPlan {
                failPlan = false
                throw CancellationError()
            }
        }
        return try await server.respond(to: request)
    }
}

@MainActor
struct RecoverySyncTests {
    private let now = Timestamp.parse("2026-12-25T20:00:00+09:00") ?? .distantPast

    private func prepare() throws -> (Store, RecoveryTransport, UUID, [HRVSample]) {
        let owner = UUID()
        let server = SampleServer(now: now)
        let recorder = RecoveryTransport(server)
        let sample = try #require(SampleData.store(server: server))
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: sample.api.accessToken,
                            transport: { try await recorder.respond(to: $0) })
        let store = Store(api: api, database: try LocalDatabase(path: nil, owner: owner), sources: sample.sources)
        store.profile = ProfileDTO(userId: owner, displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 450, metricSources: MetricSources(), onboardedAt: Timestamp.format(now))
        store.isLoaded = true
        var samples: [HRVSample] = []
        for offset in (0...7).reversed() {
            let date = now.addingTimeInterval(-Double(offset) * 86_400)
            store.metrics.append(DailyMetrics(day: Timestamp.day(date), sleepMinutes: 450, hrvSource: "apple/a"))
            if offset > 0 { samples.append(HRVSample(end: date, value: 60, sourceID: "a")) }
        }
        samples.append(HRVSample(end: now.addingTimeInterval(-1200), value: 30, sourceID: "a"))
        samples.append(HRVSample(end: now.addingTimeInterval(-120), value: 30, sourceID: "a"))
        return (store, recorder, owner, samples)
    }

    @Test func failedDeliveryRetriesWithoutASecondMeasurementAndOnlyAcknowledgedPlansAreReused() async throws {
        let (store, transport, owner, samples) = try prepare()
        let version = store.planRequest
        await store.applyRecovery(samples, to: owner)
        #expect(store.recoverySync.applied == nil)
        #expect(store.recoverySync.uploaded == nil)
        #expect(store.planRequest == version)
        #expect(store.dayInput(now: now).omitCondition == true)
        await store.applyRecovery(samples, to: owner)
        #expect(store.recoverySync.applied?.ease == true)
        #expect(store.recoverySync.applied?.omit == false)
        #expect(store.recoverySync.uploaded?.input.level == "steady")
        #expect(store.condition?.recovery.band == .low)
        #expect(store.metrics.last?.recoveryScore == nil)
        let display = MetricBuilder(store.metrics, condition: store.condition, now: now)
        let recovery = try #require(store.condition?.recovery)
        let chart = display.detail(for: recovery, openTaskCount: 0)
        #expect(chart.series.first { $0.id == "スコア" }?.values.last?.value == recovery.score.map(Double.init))
        #expect(display.week.last?.value == store.condition?.score)
        #expect(store.metrics.last?.recoveryScore == nil)
        #expect(try store.database.metrics().last?.recoveryScore == nil)
        #expect(store.dayInput(now: now.addingTimeInterval(5401)).easeForNow == nil)
        await store.applyRecovery(samples, to: owner)
        #expect(await transport.plans.count == 2)
        #expect(await transport.uploads.count == 2)
        let sent = try #require(await transport.uploads.last)
        let body = try #require(JSONSerialization.jsonObject(with: sent) as? [String: Any])
        #expect(body["recoveryBand"] is NSNull)
        #expect(body["easeForNow"] == nil)
        let sentPlan = try #require(await transport.plans.last)
        let plan = try #require(JSONSerialization.jsonObject(with: sentPlan) as? [String: Any])
        #expect(plan["easeForNow"] as? Bool == true)
        #expect(!plan.keys.contains { $0.lowercased().contains("hrv") })
        await store.applyRecovery([], to: owner)
        #expect(store.dayInput(now: now).easeForNow == nil)
        #expect(store.recoverySync.applied?.ease == false)
        #expect(await transport.plans.count == 3)
        #expect(await transport.uploads.count == 2)
    }

    @Test func aPendingUserPlanWinsAndIsNotInvalidated() async throws {
        let (store, transport, owner, samples) = try prepare()
        let version = store.planRequest
        store.planningReads = 1
        await store.applyRecovery(samples, to: owner)
        #expect(await store.refreshPlan(now: now, recoveryOnly: true) == false)
        #expect(store.planRequest == version)
        #expect(await transport.plans.isEmpty)
        #expect(await transport.uploads.isEmpty)
        store.planningReads = 0
        #expect(store.hrvObserverOwner == owner)
    }

    @Test func aBackgroundLaunchWithoutADailyScoreDoesNotReuseYesterdayOrAnEarlierServerResult() throws {
        let (store, _, _, _) = try prepare()
        try store.database.save(store.metrics)
        store.metrics = try store.database.metrics()
        #expect(store.dayInput(now: now).omitCondition == true)
        #expect(store.dayInput(now: now).easeForNow == nil)
    }
}
