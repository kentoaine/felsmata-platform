import Foundation
import Testing
@testable import FELSMATA

struct SleepAndScheduleTests {
    @Test func overlappingSleepRecordsAreCountedOnce() {
        let nights = SleepNights.summarize([
            SleepSegment(stage: .core, start: TestDay.at(23, day: 6), end: TestDay.at(7), sourceID: "a"),
            SleepSegment(stage: .core, start: TestDay.at(0), end: TestDay.at(6), sourceID: "a"),
            SleepSegment(stage: .deep, start: TestDay.at(1), end: TestDay.at(2), sourceID: "a"),
        ], calendar: TestDay.tokyo)
        #expect(nights.count == 1)
        #expect(nights.first?.day == "2026-12-07")
        #expect(nights.first?.asleepMinutes == 480)
        #expect(nights.first?.deepMinutes == 60)
        #expect(nights.first?.remMinutes == nil)
    }

    @Test func shortNapsAreNotNights() {
        let nap = SleepSegment(stage: .core, start: TestDay.at(14), end: TestDay.at(14, 40), sourceID: "a")
        #expect(SleepNights.summarize([nap], calendar: TestDay.tokyo).isEmpty)
    }

    @Test func scheduleLoadMergesOverlappingEvents() {
        let load = ScheduleLoad.measure(events: [
            BusyInterval(start: TestDay.at(10), end: TestDay.at(12), title: "a"),
            BusyInterval(start: TestDay.at(11), end: TestDay.at(13), title: "b"),
        ], awakeFrom: TestDay.at(8), awakeTo: TestDay.at(0, day: 8), lateFrom: TestDay.at(21))
        #expect(load == ScheduleLoad(fixedMinutes: 180, freeMinutes: 780, longestFreeMinutes: 660, eventCount: 2,
                                     lateEventCount: 0, longestBusyMinutes: 180))
    }

    @Test func scheduleLoadJoinsShortGapsAndCountsLateEvents() {
        let load = ScheduleLoad.measure(events: [
            BusyInterval(start: TestDay.at(9), end: TestDay.at(10), title: "a"),
            BusyInterval(start: TestDay.at(10, 10), end: TestDay.at(11), title: "b"),
            BusyInterval(start: TestDay.at(11, 15), end: TestDay.at(12), title: "c"),
            BusyInterval(start: TestDay.at(20, 30), end: TestDay.at(21, 30), title: "d"),
        ], awakeFrom: TestDay.at(8), awakeTo: TestDay.at(0, day: 8), lateFrom: TestDay.at(21))
        #expect(load.longestBusyMinutes == 120)
        #expect(load.lateEventCount == 1)
        #expect(load.eventCount == 4)
    }
}
