import Foundation
import Testing
@testable import FELSMATA

struct CycleDayTests {
    private let starts = ["2026-10-01", "2026-10-29", "2026-11-26"]

    @Test func predictedStartAndTheDayBeforeAreMarked() {
        #expect(EaseSignal.cycleDay(starts: starts, today: "2026-12-24") == .start)
        #expect(EaseSignal.cycleDay(starts: starts, today: "2026-12-23") == .eve)
        #expect(EaseSignal.cycleDay(starts: starts, today: "2026-12-22") == .none)
        #expect(EaseSignal.cycleDay(starts: starts, today: "2026-12-25") == .none)
    }

    @Test func recordedStartTodayIsMarked() {
        #expect(EaseSignal.cycleDay(starts: starts, today: "2026-11-26") == .start)
    }

    @Test func noRecordsGiveNoMark() {
        #expect(EaseSignal.cycleDay(starts: [], today: "2026-12-24") == .none)
        #expect(EaseSignal.cycleDay(starts: ["2026-11-26"], today: "2026-12-23") == .none)
    }
}

struct TendencyTests {
    private let starts = ["2026-08-01", "2026-08-29", "2026-09-26", "2026-10-24", "2026-11-21"]
    private let today = "2026-12-01"

    private func scores(dropped: Set<String>, drop: Int) -> [String: Int] {
        var result: [String: Int] = [:]
        let first = EaseSignal.dayIndex("2026-07-25") ?? 0
        let last = EaseSignal.dayIndex(today) ?? 0
        for index in first...last {
            let day = EaseSignal.dayString(index)
            result[day] = dropped.contains(day) ? 70 - drop : 70
        }
        return result
    }

    private func edgeDays(_ starts: [String]) -> Set<String> {
        Set(starts.flatMap { start -> [String] in
            let index = EaseSignal.dayIndex(start) ?? 0
            return [EaseSignal.dayString(index - 1), start]
        })
    }

    @Test func tendencyWhenEdgeDaysAreEightPointsLowerEveryCycle() {
        let result = EaseSignal.hasTendency(starts: starts, scores: scores(dropped: edgeDays(starts), drop: 8), today: today)
        #expect(result)
    }

    @Test func sevenPointsIsNotEnough() {
        let result = EaseSignal.hasTendency(starts: starts, scores: scores(dropped: edgeDays(starts), drop: 7), today: today)
        #expect(!result)
    }

    @Test func twoThirdsOfTheCyclesIsEnoughButHalfIsNot() {
        let ends = Array(starts.dropFirst())
        #expect(EaseSignal.hasTendency(starts: starts, scores: scores(dropped: edgeDays(Array(ends.prefix(3))), drop: 10), today: today))
        #expect(!EaseSignal.hasTendency(starts: starts, scores: scores(dropped: edgeDays(Array(ends.prefix(2))), drop: 10), today: today))
    }

    @Test func fewerThanThreeCyclesGiveNoTendency() {
        let short = Array(starts.prefix(3))
        #expect(!EaseSignal.hasTendency(starts: short, scores: scores(dropped: edgeDays(short), drop: 20), today: today))
    }

    @Test func missingScoresGiveNoTendency() {
        #expect(!EaseSignal.hasTendency(starts: starts, scores: [:], today: today))
    }
}

struct EaseTodayTests {
    @Test func cycleNeedsToggleTendencyAndAnEdgeDay() {
        #expect(EaseSignal.easeToday(cycleEnabled: true, tendency: true, cycle: .eve))
        #expect(EaseSignal.easeToday(cycleEnabled: true, tendency: true, cycle: .start))
        #expect(!EaseSignal.easeToday(cycleEnabled: false, tendency: true, cycle: .start))
        #expect(!EaseSignal.easeToday(cycleEnabled: true, tendency: false, cycle: .start))
        #expect(!EaseSignal.easeToday(cycleEnabled: true, tendency: true, cycle: .none))
    }
}

struct FutureBusyTests {
    @Test func sendsNoTitlesAndMarksLifeBlocks() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = FutureBusy.window(now: now)
        let event = BusyInterval(start: window.lowerBound.addingTimeInterval(3600), end: window.lowerBound.addingTimeInterval(7200), title: "秘密の予定")
        let block = LifeBlock(kind: .experiment, name: "実験", schedule: .once(start: window.lowerBound.addingTimeInterval(10_800), end: window.lowerBound.addingTimeInterval(14_400)))
        let input = FutureBusy.input(calendarEvents: [event], blocks: [block], now: now)

        let text = try #require(String(data: APIClient.encoder.encode(input), encoding: .utf8))
        #expect(!text.contains("秘密の予定") && !text.contains("title") && !text.contains("実験"))
        #expect(input.busy.count == 2)
        #expect(input.busy.first?.noTaskOnly == nil)
        #expect(input.busy.last?.noTaskOnly == true)
    }

    @Test func aSixWeekWindowOnlyAdvertisesDaysWithCompleteData() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = FutureBusy.window(now: now)
        let start = window.lowerBound
        #expect(window.upperBound.timeIntervalSince(start) == 42 * 86_400)
        let events = (0..<500).map { index in
            let time = start.addingTimeInterval(Double(index) * 60)
            return BusyInterval(start: time, end: time.addingTimeInterval(30), title: "")
        }
        let boundary = start.addingTimeInterval(86_400)
        let later = BusyInterval(start: boundary, end: boundary.addingTimeInterval(900), title: "")
        let input = FutureBusy.input(calendarEvents: [later] + events.reversed(), blocks: [], now: now)
        #expect(input.busy.count == 500)
        #expect(input.busy.allSatisfy { $0.end <= boundary })
        #expect(input.through == Timestamp.planDay(start))

        let block = LifeBlock(kind: .experiment, schedule: .once(start: start, end: start.addingTimeInterval(60)))
        let missing = FutureBusy.input(calendarEvents: events, blocks: [block], now: now)
        #expect(missing.busy.isEmpty)
        #expect(missing.through == Timestamp.planDay(now))
    }

    @Test func acceptsExactlyFiveHundredAndClipsTheOuterEdges() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = FutureBusy.window(now: now)
        let event = BusyInterval(start: window.lowerBound.addingTimeInterval(-1),
                                 end: window.upperBound.addingTimeInterval(1), title: "")
        let input = FutureBusy.input(calendarEvents: Array(repeating: event, count: 500), blocks: [], now: now)
        #expect(input.busy.count == 500)
        #expect(input.through == Timestamp.planDay(window.upperBound.addingTimeInterval(-1)))
        #expect(input.busy.allSatisfy { $0.start == window.lowerBound && $0.end == window.upperBound })
    }

    @Test func eventsOutsideTheWindowAreDropped() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = FutureBusy.window(now: now)
        let today = BusyInterval(start: window.lowerBound.addingTimeInterval(-7200), end: window.lowerBound.addingTimeInterval(-3600), title: "")
        let later = BusyInterval(start: window.upperBound.addingTimeInterval(3600), end: window.upperBound.addingTimeInterval(7200), title: "")
        #expect(FutureBusy.input(calendarEvents: [today, later], blocks: [], now: now).busy.isEmpty)
    }
}
