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

    @MainActor @Test func onlyUpcomingTaskOnlyRulesReachCallMemoryAsTimes() throws {
        let now = try #require(Timestamp.parse("2026-12-07T09:00:00+09:00"))
        let store = try #require(SampleData.store())
        let weekly = LifeBlock.Schedule.weekly(weekdays: [2], startMinute: 570, endMinute: 600)
        let approved = LifeBlock(kind: .other, name: "端末だけの名前", blocksCalls: false, schedule: weekly)
        store.lifeBlocks = [approved, LifeBlock(kind: .other, name: "通話も避ける", schedule: weekly),
                            LifeBlock(kind: .other, name: "休息", schedule: .once(start: now, end: now.addingTimeInterval(1200))),
                            LifeBlock(kind: .other, blocksCalls: false, schedule: .weekly(weekdays: [2], startMinute: 420, endMinute: 480))]
        let call = store.callStartInput(kind: .morning, now: now)
        #expect(call.localMemories == ["作業を置かない時間 9:30から30分"])
        let json = String(decoding: try APIClient.encoder.encode(call), as: UTF8.self)
        for value in ["端末だけの名前", "通話も避ける", "休息", "title", "place", "location"] {
            #expect(!json.contains(value))
        }
        store.lifeBlocks.removeFirst()
        #expect(store.callStartInput(kind: .morning, now: now).localMemories.isEmpty)
    }

    @MainActor @Test func nextDayPrefixAndRemainingMinutesUseTheActualCallClock() throws {
        let now = try #require(Timestamp.parse("2026-12-07T23:00:00+09:00"))
        let store = try #require(SampleData.store())
        store.lifeBlocks = [LifeBlock(kind: .other, blocksCalls: false, schedule: .weekly(weekdays: [3], startMinute: 0, endMinute: 60))]
        #expect(store.callStartInput(kind: .manual, now: now).localMemories == ["作業を置かない時間 翌0:00から60分"])
        let after = now.addingTimeInterval(90 * 60)
        #expect(store.callStartInput(kind: .manual, now: after).localMemories == ["作業を置かない時間 0:30から30分"])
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
