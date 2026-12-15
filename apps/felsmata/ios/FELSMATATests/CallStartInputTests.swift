import Foundation
import Testing
@testable import FELSMATA

struct CallStartInputTests {
    @Test func startBodyCarriesEveryFieldOfTheDayInput() throws {
        let routine = LifeRoutine(breakfast: 420, lunch: 720, dinner: 1140, prepMinutes: 30)
        let day = DayInput(now: Date(timeIntervalSince1970: 1_800_000_000), events: [], routine: routine)

        let planBody = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(day)) as? [String: Any])
        let callBody = try #require(JSONSerialization.jsonObject(
            with: APIClient.encoder.encode(CallStartInput(kind: .manual, day: day, localMemories: ["メモ"]))) as? [String: Any])

        #expect(Set(planBody.keys).isSubset(of: Set(callBody.keys)))
        #expect(planBody.keys.contains("meals") && planBody.keys.contains("prepMinutes"))
        #expect(Set(callBody.keys).subtracting(planBody.keys) == ["kind", "localMemories"])
        #expect(callBody["kind"] as? String == "manual")
        #expect(callBody["prepMinutes"] as? Int == 30)
    }

    @Test func unsetOptionalDayFieldsAreNotSent() throws {
        let day = DayInput(now: .now, events: [])
        let body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(day)) as? [String: Any])

        #expect(body["easeToday"] == nil)
        #expect(body["offerRest"] == nil)
        #expect(body["sleep"] == nil)
        #expect(body["future"] == nil)
        #expect(body["meals"] == nil)
    }

    @MainActor @Test func planAndCallKeepSleepReadingsAndEventTitlesOnDevice() throws {
        let now = try #require(Timestamp.parse("2026-12-15T10:00:00+09:00"))
        let event = BusyInterval(start: now, end: now.addingTimeInterval(1200), title: "架空の予定")
        let store = try #require(SampleData.store())
        store.metrics = [DailyMetrics(day: "2026-12-15", sleepMinutes: 390, sleepStart: now.addingTimeInterval(-36_000),
                                      sleepEnd: now.addingTimeInterval(-9_000), hrv: 33, restingHeartRate: 65)]
        let input = store.dayInput(now: now)
        #expect(input.offerRest == true)
        let encoded = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
        #expect(Set(encoded.keys) == ["now", "events", "offerRest"])
        let day = DayInput(now: now, events: [event], offerRest: input.offerRest == true)
        let call = CallStartInput(kind: .morning, day: day, localMemories: [])
        for bytes in try [APIClient.encoder.encode(day), APIClient.encoder.encode(call)] {
            let object = try #require(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
            #expect(object["offerRest"] as? Bool == true)
            #expect(Set(object.keys).isSubset(of: ["now", "kind", "events", "offerRest", "localMemories"]))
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
