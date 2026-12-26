import Foundation
import Testing
@testable import FELSMATA

struct GregorianDayTests {
    @Test(arguments: [Calendar.Identifier.japanese, .buddhist, .gregorian])
    func recordKeysAndPlanComparisonsUseGregorianYears(identifier: Calendar.Identifier) throws {
        var calendar = Calendar(identifier: identifier)
        calendar.timeZone = TestDay.tokyo.timeZone
        let midnight = TestDay.at(0)
        #expect(Timestamp.day(midnight, calendar: calendar) == "2026-12-07")
        #expect(Timestamp.date(day: "2026-12-07", calendar: calendar) == midnight)
        #expect(Timestamp.planDay(TestDay.at(3, 59), calendar: calendar) == "2026-12-06")
        #expect(Timestamp.planDay(TestDay.at(4), calendar: calendar) == "2026-12-07")
        #expect(Timeline.shouldReplaceTimeline(with: [], planDate: "2026-12-07", now: midnight, calendar: calendar))
        let nights = SleepNights.summarize([
            SleepSegment(stage: .core, start: TestDay.at(23, day: 6), end: TestDay.at(7), sourceID: "a")
        ], now: TestDay.at(8), calendar: calendar)
        #expect(nights.first?.day == "2026-12-07")
        var stored = ["2026-12-07": DailyMetrics(day: "2026-12-07", sleepMinutes: 480)]
        HRVSample.record([HRVSample(end: TestDay.at(7), value: 50, sourceID: "a")], in: &stored, now: TestDay.at(8), calendar: calendar)
        #expect(stored.count == 1)
        #expect(stored["2026-12-07"]?.sleepMinutes == 480)
        #expect(stored["2026-12-07"]?.hrv == 50)
        calendar.timeZone = .gmt
        #expect(Timestamp.day(midnight, calendar: calendar) == "2026-12-06")
        #expect(Timestamp.planDay(TestDay.at(4)) == "2026-12-07")
    }

    @Test func gregorianDevicesKeepExistingLocalRecordKeys() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        for date in [TestDay.at(0), TestDay.at(4), TestDay.at(23, 59), try #require(Timestamp.parse("2024-02-29T09:00:00Z"))] {
            let parts = calendar.dateComponents([.year, .month, .day], from: date)
            let stored = String(format: "%04d-%02d-%02d", try #require(parts.year), try #require(parts.month), try #require(parts.day))
            #expect(Timestamp.day(date) == stored)
            #expect(Timestamp.date(day: stored) == calendar.startOfDay(for: date))
        }
    }
}
