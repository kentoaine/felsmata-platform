import CoreLocation
import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct PlanningPlacesTests {
    private var now: Date { PlaceHistoryTests().now }
    private func at(_ seconds: Int) -> Date { now.addingTimeInterval(TimeInterval(seconds)) }

    private func calendarPlace(_ name: String, label: PlaceLabel) throws -> CalendarPlace {
        let database = try LocalDatabase(path: nil)
        let point = PlaceHistoryTests().point(0)
        try database.labelPlace(point, as: label, name: name, now: now)
        return try #require(CalendarPlace(point: nil, location: name, title: nil, places: database.savedPlaces()))
    }

    @Test func eventMatchesNearestBeforeNameThenUsesOnlyAnExplicitFallback() throws {
        let db = try LocalDatabase(path: nil)
        let fixture = PlaceHistoryTests()
        try db.labelPlace(fixture.point(0), as: .work, name: "  実習室\n", now: now)
        try db.labelPlace(fixture.point(1), as: .other, name: "分室", now: now)
        let places = try db.savedPlaces()
        func match(_ location: String?, title: String? = nil, point: CLLocation? = nil) -> CalendarPlace? {
            CalendarPlace(point: point, location: location, title: title, places: places)
        }
        #expect(match("分室", point: fixture.point(0))?.label == .work)
        #expect(match("校内の分室")?.label == .other)
        #expect(match(nil, title: "実習室 入口")?.label == .work)
        #expect(match("未登録の会場")?.label == .away)
        #expect(match("未登録の会場")?.savedID == nil)
        #expect(match(" \n", title: "") == nil)
        #expect(match(nil) == nil)
    }

    @Test func upgradingFromEventLearningAndReopeningKeepsBothFeatures() throws {
        let queue = try DatabaseQueue()
        let migrator = LocalDatabase.migrator
        let order = ["v1", "v2", "v3", "v4", "eventEnd", "callPlaces", "eventLearning", "planningPlaces"]
        #expect(Array(migrator.migrations.prefix(order.count)) == order)
        try migrator.migrate(queue, upTo: "eventLearning")
        let event = EventEnd(at: now, reply: .ignored, excludedFromLearning: true)
        try queue.write { db in try event.insert(db) }
        try migrator.migrate(queue)
        let block = LifeBlock(kind: .other, place: .other, schedule: .weekly(weekdays: [2], startMinute: 480, endMinute: 540))
        try queue.write { db in try block.insert(db) }
        try LocalDatabase.migrator.migrate(queue)
        try queue.read { db in
            #expect(try migrator.appliedMigrations(db) == migrator.migrations)
            let saved = try #require(try EventEnd.fetchOne(db, key: event.id))
            #expect(saved.reply == .ignored && saved.excludedFromLearning)
            #expect(try LifeBlock.fetchAll(db) == [block])
        }
    }

    @Test func migratingDoesNotRelabelExistingRows() throws {
        let queue = try DatabaseQueue()
        try queue.write { db in
            try db.execute(sql: "CREATE TABLE savedPlace (label TEXT NOT NULL)")
            try db.execute(sql: "INSERT INTO savedPlace (label) VALUES (?)", arguments: [PlaceLabel.work.rawValue])
            try db.execute(sql: "CREATE TABLE lifeSpan (name TEXT NOT NULL)")
            try db.execute(sql: "INSERT INTO lifeSpan (name) VALUES ('時間帯')")
            try LocalDatabase.migratePlanningPlaces(db)
            let label = try String.fetchOne(db, sql: "SELECT label FROM savedPlace WHERE name IS NULL")
            let block = try String.fetchOne(db, sql: "SELECT name FROM lifeSpan WHERE place IS NULL")
            #expect(label == PlaceLabel.work.rawValue)
            #expect(block == "時間帯")
        }
    }

    @Test func storedNamesAndRoutinePlacesAreOptionalAndClearedTogether() throws {
        let db = try LocalDatabase(path: nil)
        let point = PlaceHistoryTests().point(0)
        try db.labelPlace(point, as: .other, name: " \n" + String(repeating: "仮", count: 22), now: now)
        let first = try #require(db.savedPlaces().first)
        #expect(first.name == String(repeating: "仮", count: 20))
        try db.labelPlace(point, as: .work, name: "  \n", now: now)
        #expect(try db.savedPlaces().first?.id == first.id)
        #expect(try db.savedPlaces().first?.name == nil)
        let block = LifeBlock(kind: .coreTime, place: .other, schedule: .once(start: now, end: at(120)))
        try db.save(block)
        #expect(try db.lifeBlocks() == [block])
        #expect(LifeBlockDraft(block: block).block.place == .other)
        try db.removePlaces()
        #expect(try db.savedPlaces().isEmpty)
        #expect(try db.lifeBlocks().first?.place == nil)
        #expect(try db.lifeBlocks().first?.id == block.id)
    }

    @Test func preferredAndHomeRegionsFitAlongsideAnotherMonitor() throws {
        let point = PlaceHistoryTests().point(0)
        let db = try LocalDatabase(path: nil)
        for i in 0..<SavedPlace.limit {
            try db.labelPlace(PlaceHistoryTests().point(Double(i)), as: i == 18 ? .home : .other, now: now)
        }
        let places = try db.savedPlaces()
        let priority = try #require(places.last)
        let other = CLCircularRegion(center: point.coordinate, radius: SavedPlace.radius, identifier: "unrelated")
        let changes = RegionChanges(current: [other], places: places, authorized: true, preferred: [priority.id])
        #expect(changes.start.count == SavedPlace.limit - 1)
        #expect(changes.start.first?.identifier == priority.regionID)
        #expect(changes.start[1].identifier == places.first { $0.label == .home }?.regionID)
        #expect(changes.stop.isEmpty)
    }

    @Test func currentWinsAndRoutinesFillOnlyUncoveredPartsOfThePlanDay() throws {
        let window = try #require(LifeBlockSchedule.planWindow(now: now))
        let blocks = [
            LifeBlock(kind: .coreTime, place: .work, schedule: .once(start: at(-86400), end: at(3600))),
            LifeBlock(kind: .other, place: .away, blocksTasks: false, schedule: .once(start: at(1200), end: at(86400))),
        ]
        let events = [BusyInterval(start: at(1800), end: at(2700), title: "予定")]
        let reading = PlaceReading(label: .other, measuredAt: now, name: "分室")
        let result = try #require(PlanningPlaces(now: now, reading: reading, events: events, blocks: blocks, calendarAvailable: true))
        #expect(result.stays == [
            .init(start: window.lowerBound, end: now, kind: .work),
            .init(start: now, end: at(1800), kind: .other),
            .init(start: at(1800), end: at(3600), kind: .work),
            .init(start: at(3600), end: window.upperBound, kind: .away),
        ])
        #expect(result.current?.name == "分室")
        #expect(CallRules.Place(reading, now: now)?.label == "away")
    }

    @Test func spansAreValidAtWirePrecisionAndCappedEvenWithManyRoutines() throws {
        let reading = PlaceReading(label: .home, measuredAt: now)
        let places = try #require(PlanningPlaces(now: now, reading: reading, events: [], blocks: [], calendarAvailable: true))
        #expect(places.stays.first?.end == at(10800))
        let blocks = (0..<60).map { index in
            LifeBlock(kind: .coreTime, place: .work, schedule: .once(start: at(index * 60), end: at(index * 60 + 30)))
        }
        let expired = PlaceReading(label: .home, measuredAt: at(-1801))
        let capped = try #require(PlanningPlaces(now: now, reading: expired, events: [], blocks: blocks, calendarAvailable: true))
        #expect(capped.stays.count == 48)
        #expect(capped.stays.allSatisfy { $0.start < $0.end && $0.kind == .work })
        #expect(zip(capped.stays, capped.stays.dropFirst()).allSatisfy { $0.end <= $1.start })
    }

    @MainActor @Test func onlyCurrentConsentAndPermissionSendKindToPlanAndCalls() throws {
        let sample = try #require(SampleData.store())
        let match = try calendarPlace("分室", label: .other)
        var devices = sample.sources
        var locationAllowed = true
        var calendarAllowed = true
        devices.currentPlace = { PlaceReading(label: .work, measuredAt: now, name: "端末限定") }
        devices.locationAvailable = { locationAllowed }
        devices.calendarAvailable = { calendarAllowed }
        devices.events = { _, _ in [BusyInterval(start: at(3600), end: at(5400), title: "予定", place: match)] }
        let store = Store(api: sample.api, database: sample.database, sources: devices)
        store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 420, metricSources: MetricSources(), aiConsentAt: Timestamp.format(now))
        store.readPlanCalendar(now: now)
        func assertPayload(_ input: some Encodable, sending: Bool, receivesEvent: Bool) throws {
            let data = try APIClient.encoder.encode(input)
            let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
            let events = try #require(body["events"] as? [[String: Any]])
            if !calendarAllowed {
                #expect(events.isEmpty)
                #expect(!receivesEvent)
            } else {
                let event = try #require(events.first)
                if receivesEvent {
                    #expect(event["place"] as? [String: String] == ["kind": "other"])
                } else {
                    #expect(event["place"] == nil)
                }
            }
            if sending {
                let stay = try #require((body["places"] as? [[String: String]])?.first)
                #expect(Set(stay.keys) == ["start", "end", "kind"])
                #expect(stay["kind"] == "work")
            } else {
                #expect(body["places"] == nil)
            }
            let text = String(decoding: data, as: UTF8.self)
            for forbidden in ["分室", "端末限定", "latitude", "longitude", "savedID", "location"] {
                #expect(!text.contains(forbidden))
            }
        }
        func check(_ sending: Bool, event: Bool) throws {
            try assertPayload(store.dayInput(now: now), sending: sending, receivesEvent: event)
            try assertPayload(store.callStartInput(kind: .manual, now: now), sending: sending, receivesEvent: event)
        }
        try check(false, event: false)
        store.profile?.aiConsentVersion = AIConsent.currentVersion
        try check(true, event: true)
        calendarAllowed = false
        try check(true, event: false)
        calendarAllowed = true
        locationAllowed = false
        try check(false, event: false)
        locationAllowed = true
        store.profile?.aiConsentAt = nil
        try check(false, event: false)
    }

    @Test func olderPlansAndUnfamiliarReasonsStillDecode() throws {
        let plain = #"{"kind":"focus","start":1,"end":2,"title":"行動"}"#
        let old = try APIClient.decoder.decode(PlanBlock.self, from: Data(plain.utf8))
        #expect(old.where == nil)
        for reason in ["memory_suits", "record_suits", "location", "future"] {
            let json = #"{"kind":"focus","start":1,"end":2,"title":"行動","where":{"kind":"other","reason":"\#(reason)"}}"#
            let block = try APIClient.decoder.decode(PlanBlock.self, from: Data(json.utf8))
            #expect(block.where?.label == .other)
            #expect(block.where?.suits == reason.hasSuffix("_suits"))
        }
    }

    @Test func localNameOnlyDecoratesMatchingFocusInTheSentWindow() {
        let current = PlanningPlaces.Current(stay: .init(start: now, end: at(1800), kind: .other), name: "分室")
        let sent = LifeBlockSchedule.Plan(events: [], localBlocks: [], currentPlace: current)
        func block(_ seconds: Int, kind: String?) -> PlanBlock {
            PlanBlock(kind: "focus", start: at(seconds).timeIntervalSince1970 * 1000,
                      end: at(seconds + 600).timeIntervalSince1970 * 1000, title: "行動",
                      where: kind.map { .init(kind: $0) })
        }
        let blocks = [block(0, kind: "other"), block(600, kind: "home"), block(1200, kind: nil), block(1800, kind: "other")]
        let day = DayPlanDTO(date: Timestamp.planDay(now), level: "steady", blocks: blocks, events: [],
                             windDownAt: at(3600), bedtimeAt: at(7200), sleepDebtMinutes: 0)
        let slots = Timeline.slots(plan: day, tasks: [], now: now, calendar: Timestamp.planCalendar, sentSchedule: sent)
            .filter { $0.kind == .task }
        #expect(slots.map { $0.place?.name } == ["分室", nil, nil, nil])
        #expect(slots.map { $0.place?.label } == [.other, .home, nil, .other])
        #expect(day.blocks.allSatisfy { $0.where?.name == nil })
    }
}
