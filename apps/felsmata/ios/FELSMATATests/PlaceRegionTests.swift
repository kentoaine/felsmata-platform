import CoreLocation
import Foundation
import Testing
@testable import FELSMATA

private actor RegionTransport {
    let server: SampleServer
    private(set) var sent: [[Date]] = []

    init(server: SampleServer) { self.server = server }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.httpMethod == "PUT", request.url?.path == "/v1/calls/schedule" {
            struct Schedule: Decodable { let checkinAfter: [Date] }
            let body = try #require(request.httpBody)
            sent.append(try APIClient.decoder.decode(Schedule.self, from: body).checkinAfter)
            let object = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
            let base: Set<String> = ["timeZone", "morningMinutes", "eveningMinutes", "bedtimeMinutes", "busy", "checkinAfter", "wakeMinutesByWeekday", "aiConsent"]
            #expect(Set(object.keys).subtracting(["avoidCalls"]) == base)
            if let times = object["avoidCalls"] {
                let spans = try #require(times as? [[String: String]])
                #expect(spans.allSatisfy { Set($0.keys) == ["start", "end"] })
            }
        }
        return try await server.respond(to: request)
    }
}

struct PlaceRegionTests {
    let place = SavedPlace(latitude: 0, longitude: 0, label: .work)
    let now = Calendar.current.startOfDay(for: .now).addingTimeInterval(13 * 3600)

    @Test func replacesOnlyOwnedRegionsAndLeavesRoomForOtherFeatures() throws {
        let other = CLCircularRegion(center: place.center.coordinate, radius: 100, identifier: "other")
        let places = (0..<20).map { SavedPlace(latitude: 0, longitude: Double($0), label: .away) }
        let first = RegionChanges(current: [], places: places, authorized: true)
        #expect(first.start.count == 20)
        #expect(first.start.allSatisfy { $0.radius == 150 && $0.notifyOnEntry && $0.notifyOnExit })
        let retained = try #require(first.start.first)
        let stale = try #require(first.start.last)
        let current: Set<CLRegion> = [other, retained, stale]
        let next = RegionChanges(current: current, places: places, authorized: true)
        #expect(next.start.count == 18)
        #expect(!next.start.contains { $0.identifier == retained.identifier })
        #expect(next.stop.map(\.identifier) == [stale.identifier])
        for changes in [RegionChanges(current: current, places: [], authorized: true),
                        RegionChanges(current: current, places: places, authorized: false)] {
            #expect(changes.start.isEmpty)
            #expect(Set(changes.stop.map(\.identifier)) == [retained.identifier, stale.identifier])
        }
        #expect(PlaceCrossing(identifier: other.identifier, entered: true) == nil)
        #expect(PlaceCrossing(identifier: PlaceCrossing.prefix, entered: true) == nil)
    }

    @MainActor @Test func coldStartEntryAndExitResendOnlyEligibleEnds() async throws {
        let visits = PlaceVisits()
        let server = SampleServer(now: now)
        let transport = RegionTransport(server: server)
        let api = APIClient(baseURL: try #require(URL(string: "https://sample.invalid")), accessToken: { "sample" },
                            transport: { try await transport.respond(to: $0) })
        let sample = try #require(SampleData.store(server: server))
        let end = now.addingTimeInterval(600)
        var sources = sample.sources
        let event = BusyInterval(start: end.addingTimeInterval(-3600), end: end, title: "端末の予定")
        sources.events = { _, _ in [event] }
        sources.currentPlace = { visits.reading(point: nil, places: [place]) }
        let store = Store(api: api, database: sample.database, sources: sources)
        let previous = now.addingTimeInterval(-2 * 86_400 - 5 * 3600)
        _ = try store.database.record(CallOutcome(at: previous, kind: "checkin", response: .declined, place: .work))
        let entry = try #require(PlaceCrossing(identifier: place.regionID, entered: true, at: now))
        let exit = try #require(PlaceCrossing(identifier: place.regionID, entered: false, at: now.addingTimeInterval(60)))

        await visits.receive(entry, authorized: false, places: [place], store: store)
        await visits.receive(entry, authorized: true, places: [], store: store)
        #expect(await server.requests.isEmpty)
        #expect(store.profile == nil)
        await visits.receive(entry, authorized: true, places: [place], store: store)
        #expect(store.profile != nil)
        #expect(sources.currentPlace()?.current(at: now) == .work)
        #expect(sources.currentPlace()?.current(at: now.addingTimeInterval(1801)) == nil)
        #expect(await transport.sent == [[]])
        await visits.receive(exit, authorized: true, places: [place], store: store)
        await visits.receive(entry, authorized: true, places: [place], store: store)
        #expect(sources.currentPlace() == nil)
        #expect(await transport.sent == [[], [end]])
        #expect(await server.requests == ["GET /v1/me", "PUT /v1/calls/schedule", "PUT /v1/calls/schedule"])

        visits.clear()
        store.profile = nil
        try store.database.save(LifeBlock(kind: .other, schedule: .once(start: now, end: end.addingTimeInterval(1800))))
        await visits.receive(exit, authorized: true, places: [place], store: store)
        #expect(await transport.sent.last == [])
    }

    @MainActor @Test func exitDoesNotReviveOlderLocationOrOverrideAnotherRegion() async throws {
        let visits = PlaceVisits()
        let store = try #require(SampleData.store())
        let other = SavedPlace(latitude: 0, longitude: 1, label: .away)
        let places = [place, other]
        let old = CLLocation(coordinate: other.center.coordinate, altitude: 0, horizontalAccuracy: 50,
                             verticalAccuracy: 50, timestamp: now.addingTimeInterval(-1))
        let entry = try #require(PlaceCrossing(identifier: place.regionID, entered: true, at: now))
        let exit = try #require(PlaceCrossing(identifier: other.regionID, entered: false, at: now.addingTimeInterval(1)))
        await visits.receive(entry, authorized: true, places: places, store: store)
        await visits.receive(exit, authorized: true, places: places, store: store)
        #expect(visits.reading(point: old, places: places)?.label == .work)
        let left = try #require(PlaceCrossing(identifier: place.regionID, entered: false, at: now.addingTimeInterval(2)))
        await visits.receive(left, authorized: true, places: places, store: store)
        #expect(visits.reading(point: old, places: places) == nil)
        let fresh = CLLocation(coordinate: other.center.coordinate, altitude: 0, horizontalAccuracy: 50,
                               verticalAccuracy: 50, timestamp: now.addingTimeInterval(3))
        #expect(visits.reading(point: fresh, places: places)?.label == .away)
    }
}
