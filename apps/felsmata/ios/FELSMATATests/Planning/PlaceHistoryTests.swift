import CoreLocation
import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct PlaceHistoryTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    func point(_ offset: Double, age: Double = 0, accuracy: Double = 25) -> CLLocation {
        CLLocation(coordinate: CLLocationCoordinate2D(latitude: 0, longitude: offset),
                   altitude: 0, horizontalAccuracy: accuracy, verticalAccuracy: -1, timestamp: now.addingTimeInterval(-age))
    }

    @Test func nearbyPointUpdatesLabelAndRetainsCenter() throws {
        let db = try LocalDatabase(path: nil)
        try db.labelPlace(point(0), as: .home, now: now)
        let original = try #require(db.savedPlaces().first)
        try db.labelPlace(point(0.001), as: .work, now: now)
        let places = try db.savedPlaces()
        #expect(places.count == 1)
        #expect(places.first?.id == original.id)
        #expect(places.first?.longitude == 0)
        #expect(SavedPlace.nearest(to: point(0.001), in: places)?.label == .work)
        #expect(SavedPlace.nearest(to: point(0.0015), in: places) == nil)
    }

    @Test func twentiethPlaceCanBeRelabeledButNotSilentlyEvicted() throws {
        let db = try LocalDatabase(path: nil)
        for index in 0..<20 { try db.labelPlace(point(Double(index)), as: .away, now: now) }
        #expect(throws: SavedPlace.Failure.full) { try db.labelPlace(point(21), as: .work, now: now) }
        try db.labelPlace(point(19), as: .home, now: now)
        #expect(try db.savedPlaces().count == 20)
        try db.removePlaces()
        #expect(try db.savedPlaces().isEmpty)
    }

    @Test func rejectsStaleFutureAndInaccuratePositions() throws {
        let db = try LocalDatabase(path: nil)
        for invalid in [point(0, age: 1801), point(0, age: -1), point(0, accuracy: 151), point(0, accuracy: -1)] {
            #expect(throws: SavedPlace.Failure.unavailable) { try db.labelPlace(invalid, as: .work, now: now) }
        }
        let reading = PlaceReading(label: .home, measuredAt: now)
        #expect(reading.current(at: now.addingTimeInterval(1800)) == .home)
        #expect(reading.current(at: now.addingTimeInterval(1801)) == nil)
        #expect(try db.savedPlaces().isEmpty)
    }

    @Test func upgradeKeepsOutcomesButDropsGridKeys() throws {
        let queue = try DatabaseQueue()
        try queue.write { db in
            try db.execute(sql: "CREATE TABLE callOutcome (id INTEGER PRIMARY KEY, at DATETIME, kind TEXT, answered BOOLEAN, place TEXT)")
            for answered in [true, false] {
                try db.execute(sql: "INSERT INTO callOutcome(at, kind, answered, place) VALUES(?, 'checkin', ?, 'grid')",
                               arguments: [now, answered])
            }
            try CallOutcome.migrateResponses(db)
            let rows = try CallOutcome.order(Column("id")).fetchAll(db)
            #expect(rows.map(\.response) == [.answered, .timedOut])
            #expect(rows.allSatisfy { $0.place == nil })
        }
    }

    @MainActor @Test func outcomeStoresFreshLabelAndCorrectionReplacesTheAnswer() throws {
        let sample = try #require(SampleData.store(server: SampleServer()))
        var sources = sample.sources
        sources.currentPlace = { PlaceReading(label: .work, measuredAt: now) }
        let store = Store(api: sample.api, database: sample.database, sources: sources)
        let session = UUID()
        let answer = store.recordCallOutcome(kind: .checkin, response: .answered, at: now)
        store.callFeedback = (session, answer)
        try store.markBadTime(sessionID: UUID())
        #expect(try store.database.callOutcomes() == [answer])
        try store.markBadTime(sessionID: session)
        try store.markBadTime(sessionID: session)
        store.recordCallOutcome(kind: .evening, response: .declined, at: now.addingTimeInterval(300))
        store.recordCallOutcome(kind: .morning, response: .timedOut, at: now.addingTimeInterval(3600))
        let outcomes = try store.database.callOutcomes()
        #expect(outcomes.map(\.response) == [.timedOut, .declined, .badTime])
        #expect(outcomes.map(\.place) == [nil, .work, .work])
        #expect(outcomes.last?.at == now)
        try store.database.removePlaces()
        #expect(try store.database.callOutcomes().allSatisfy { $0.place == nil })
        try store.database.eraseAll()
        #expect(try store.database.callOutcomes().isEmpty)
    }
}
