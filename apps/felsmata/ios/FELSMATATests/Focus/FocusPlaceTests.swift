import Foundation
import Testing
@testable import FELSMATA

struct FocusPlaceTests {
    private let target = FocusTarget(taskID: UUID(), nodeID: UUID())
    private let now = Date.now

    private func body(_ entry: FocusSessionLog.Entry, allowed: Bool) throws -> [String: Any] {
        let data = try APIClient.encoder.encode(FocusSessionLog.Upload(entry: entry, sharePlace: allowed))
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func continuationSamplesAgainAndClosingsUseTheOriginalKind() throws {
        var log = FocusSessionLog()
        log.start(target, at: now, place: PlaceTag(kind: .work))
        log = try JSONDecoder().decode(FocusSessionLog.self, from: JSONEncoder().encode(log))
        log.apply(.tick, at: now.addingTimeInterval(1500))
        log.apply(.takeBreak, at: now.addingTimeInterval(1510))
        log.apply(.continueFocus, at: now.addingTimeInterval(1810), nextPlace: PlaceTag(kind: .other))
        log.apply(.stop, at: now.addingTimeInterval(1820))
        #expect(log.pending.map { $0.place?.kind } == [.work, .work, .other, .other])
        for entry in log.pending {
            let place = try #require(body(entry, allowed: true)["place"] as? [String: String])
            #expect(Set(place.keys) == ["kind"])
            #expect(place["kind"] == entry.place?.kind.rawValue)
            #expect(try body(entry, allowed: false)["place"] == nil)
        }
    }

    @Test func oldSessionHasNoPlaceAndNeverGainsOneAtTheEnd() throws {
        var log = FocusSessionLog()
        log.start(target, at: now)
        let data = try JSONEncoder().encode(log)
        #expect(!String(decoding: data, as: UTF8.self).contains("place"))
        var restored = try JSONDecoder().decode(FocusSessionLog.self, from: data)
        restored.apply(.done, at: now.addingTimeInterval(30))
        let closing = try #require(restored.pending.last)
        #expect(try body(closing, allowed: true)["place"] == nil)
        #expect(try body(closing, allowed: true)["completed"] as? Bool == true)
    }

    @Test func erasingPlacesWhileOpeningIsInFlightKeepsTheClosing() throws {
        var log = FocusSessionLog()
        log.start(target, at: now, place: .init(kind: .away))
        let opening = try #require(log.pending.first)
        log.forgetPlaces()
        log.apply(.stop, at: now.addingTimeInterval(60))
        log.remove(opening)
        #expect(log.pending.count == 1)
        #expect(log.pending.first?.place == nil)
        #expect(log.pending.first?.endReason == .stopped)
    }

    @MainActor @Test func startingAndMovingOnlyUploadTheFreshInitialKind() async throws {
        let server = SampleServer(now: now)
        let sample = try #require(SampleData.store(server: server))
        var sources = sample.sources
        var reading = PlaceReading(label: .other, measuredAt: now, name: "分室")
        sources.locationAvailable = { true }
        sources.currentPlace = { reading }
        let store = Store(api: sample.api, database: sample.database, sources: sources)
        await store.load()
        let (task, action) = try #require(store.nextAction)
        #expect(store.sharedPlace(at: now) == nil)
        store.profile?.aiConsentVersion = AIConsent.currentVersion
        store.profile?.aiConsentAt = Timestamp.format(now)
        #expect(store.sharedPlace(at: now.addingTimeInterval(1801)) == nil)
        store.startFocus(on: task.id, nodeID: action.id, now: now)
        await store.focusTracker.flush()?.value
        reading = PlaceReading(label: .home, measuredAt: now)
        store.handleFocus(.stop, at: now.addingTimeInterval(30))
        await store.focusTracker.flush()?.value
        let entries = await server.recordings
        #expect(entries.map { $0.place?.kind } == [.other, .other])
    }

    @MainActor @Test(arguments: [true, false])
    func retryChecksPermissionAgainAfterRelaunch(allowed: Bool) async throws {
        let owner = UUID()
        let suite = "FocusPlaceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let offline = try #require(SampleData.store(offline: true))
        let first = FocusTracker(api: offline.api, owner: owner, defaults: defaults)
        first.placeAccess = { .allowed }
        first.start(target, at: now, place: .init(kind: .work))
        first.apply(.stop, at: now.addingTimeInterval(1))
        await first.flush()?.value
        #expect(first.deliveryFailed)
        first.detach()
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        let second = FocusTracker(api: sample.api, owner: owner, defaults: defaults)
        second.placeAccess = { .awaitingProfile }
        await second.flush()?.value
        #expect(await server.requests.isEmpty)
        second.placeAccess = { allowed ? .allowed : .denied }
        await second.flush()?.value
        let entries = await server.recordings
        #expect(entries.count == 2)
        #expect(entries.allSatisfy { $0.place?.kind == (allowed ? PlaceKind.work : nil) })
        #expect(entries.last?.endReason == .stopped)
        #expect(!second.deliveryFailed)
    }

    @MainActor @Test func revokedConsentClearsTheActiveSessionBeforeReenabling() async throws {
        let server = SampleServer(now: now)
        let sample = try #require(SampleData.store(server: server))
        var sources = sample.sources
        sources.locationAvailable = { true }
        sources.currentPlace = { PlaceReading(label: .work, measuredAt: now) }
        let store = Store(api: sample.api, database: sample.database, sources: sources)
        await store.load()
        let (task, action) = try #require(store.nextAction)
        store.profile?.aiConsentVersion = AIConsent.currentVersion
        store.profile?.aiConsentAt = Timestamp.format(now)
        store.startFocus(on: task.id, nodeID: action.id, now: now)
        store.profile?.aiConsentAt = nil
        #expect(store.focusTracker.session?.place == nil)
        store.profile?.aiConsentAt = Timestamp.format(now)
        store.handleFocus(.stop, at: now.addingTimeInterval(5))
        await store.focusTracker.flush()?.value
        let entries = await server.recordings
        #expect(entries.count == 2)
        #expect(entries.allSatisfy { $0.place == nil })
    }
}
