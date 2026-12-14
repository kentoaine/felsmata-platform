import Foundation
import Testing
@testable import FELSMATA

struct CallStartInputTests {
    @Test func startBodyCarriesEveryFieldOfTheDayInput() throws {
        let routine = LifeRoutine(breakfast: 420, lunch: 720, dinner: 1140, prepMinutes: 30)
        let day = DayInput(now: Date(timeIntervalSince1970: 1_800_000_000), events: [], sleep: [], routine: routine)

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
        let day = DayInput(now: .now, events: [], sleep: [])
        let body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(day)) as? [String: Any])

        #expect(body["easeToday"] == nil)
        #expect(body["future"] == nil)
        #expect(body["meals"] == nil)
    }
}
