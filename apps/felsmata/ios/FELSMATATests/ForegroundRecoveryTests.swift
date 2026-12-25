import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct ForegroundRecoveryTests {
    private let now = Timestamp.parse("2026-12-25T18:00:00+09:00") ?? .distantPast

    private func makeStore(owner: UUID, at date: Date) throws -> Store {
        let sample = try #require(SampleData.store(server: SampleServer(now: date)))
        let store = Store(api: sample.api, database: try LocalDatabase(path: nil, owner: owner), sources: sample.sources)
        store.profile = ProfileDTO(userId: owner, displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 450, metricSources: MetricSources(), onboardedAt: Timestamp.format(date))
        store.isLoaded = true
        return store
    }

    @Test func ownerSourceAndOnboardingControlObservation() throws {
        let owner = UUID()
        let store = try makeStore(owner: owner, at: now)
        #expect(store.hrvObserverOwner == owner)
        store.profile?.metricSources.hrv = "oura"
        #expect(store.hrvObserverOwner == nil)
        store.profile?.metricSources.hrv = "apple"
        store.profile?.onboardedAt = nil
        #expect(store.hrvObserverOwner == nil)
        store.profile?.onboardedAt = Timestamp.format(now)
        store.profile?.userId = UUID()
        #expect(store.hrvObserverOwner == nil)
        store.profile?.userId = owner
        store.isLoaded = false
        #expect(store.hrvObserverOwner == nil)
    }

    @Test func newAndRemovedReadingsDoNotReplaceSleepOrCalendarData() throws {
        let original = DailyMetrics(day: Timestamp.day(now), sleepMinutes: 410, fixedMinutes: 45, hrvSource: "apple")
        let earlier = HRVSample(end: now.addingTimeInterval(-120), value: 38, sourceID: "a")
        let later = HRVSample(end: now, value: 42, sourceID: "a")
        let latest = try #require(CurrentRecovery.updating(original, samples: [later, earlier], now: now))
        #expect(latest.hrv == 40)
        #expect(latest.sleepMinutes == 410)
        #expect(latest.fixedMinutes == 45)
        #expect(latest.hrvSource == "apple/a")
        #expect(CurrentRecovery.expirations(latest, after: now) == [earlier, later].map {
            $0.end.addingTimeInterval(CapacityReading.tiredSpan + 1)
        })
        #expect(CurrentRecovery.updating(latest, samples: [], now: now) == original)
        #expect(CurrentRecovery.updating(original, samples: [later], now: now.addingTimeInterval(86_400)) == nil)
    }

    @Test func anotherAccountOrAnotherSourceCannotChangeTheEstimate() async throws {
        let owner = UUID()
        let store = try makeStore(owner: owner, at: now)
        let row = DailyMetrics(day: Timestamp.day(now), sleepMinutes: 400, hrv: 65, hrvSource: "apple/a")
        store.metrics = [row]
        await store.applyRecovery([], to: UUID())
        #expect(store.metrics == [row])
        store.profile?.metricSources.hrv = "oura"
        await store.applyRecovery([], to: owner)
        #expect(store.metrics == [row])
    }

    @Test func aMissingEstimateExcludesTheOldBandFromTheSamePlanningDay() async throws {
        let noon = try #require(Timestamp.parse("2026-12-25T12:00:00+09:00"))
        let store = try makeStore(owner: UUID(), at: noon)
        let blank = ConditionEstimator.estimate(today: DailyMetrics(day: Timestamp.day(noon)), history: [], sleepNeedMinutes: 450)
        await store.updateCondition(blank, at: noon)
        let matches = Timestamp.day(noon) == Timestamp.planDay(noon)
        #expect(store.dayInput(now: noon).omitCondition == (matches ? true : nil))
        #expect(store.callStartInput(kind: .manual, now: noon).day.omitCondition == (matches ? true : nil))
        #expect(store.dayInput(now: noon.addingTimeInterval(86_400)).omitCondition == nil)
    }
}
