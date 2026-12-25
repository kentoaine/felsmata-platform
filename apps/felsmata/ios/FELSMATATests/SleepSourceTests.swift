import Foundation
import Testing
@testable import FELSMATA

struct SleepSourceTests {
    private let calendar = Timestamp.planCalendar
    private let today = Timestamp.date(day: "2026-05-01", calendar: Timestamp.planCalendar) ?? .distantPast

    private func segment(_ source: String, _ age: Int, _ start: Int, _ end: Int, _ stage: SleepSegment.Stage = .core) -> SleepSegment {
        let day = calendar.date(byAdding: .day, value: -age, to: today) ?? .distantPast
        return SleepSegment(stage: stage, start: day.addingTimeInterval(Double(start) * 3600),
                            end: day.addingTimeInterval(Double(end) * 3600), sourceID: source)
    }

    private func nights(_ segments: [SleepSegment]) -> [NightSummary] {
        SleepNights.summarize(segments, now: today.addingTimeInterval(21 * 3600), calendar: calendar)
    }

    @Test func usesOneSourcesTimesGapsAndStagesEvenWhenAnotherCoversMore() throws {
        let main = [segment("b", 1, 0, 7), segment("b", 0, 0, 3), segment("b", 0, 4, 7),
                    segment("b", 0, 1, 2, .deep), segment("b", 0, 1, 2, .deep)]
        let other = [segment("a", 0, -1, 8), segment("a", 0, 2, 4, .deep), segment("a", 0, 5, 7, .rem)]
        let result = nights(main + other)
        let night = try #require(result.last)
        #expect(result.count == 2)
        #expect(night.start == today)
        #expect(night.end == today.addingTimeInterval(7 * 3600))
        #expect(night.asleepMinutes == 360)
        #expect(night.deepMinutes == 60)
        #expect(night.remMinutes == nil)
    }

    @Test func missingPrimaryUsesTheHighestRankedAvailableSource() throws {
        let main = (1...4).map { segment("a", $0, 0, 6) }
        let others = [segment("b", 1, 0, 8), segment("b", 0, 0, 5), segment("c", 0, 0, 8, .rem)]
        let result = nights(others + main)
        #expect(result.map(\.asleepMinutes) == [360, 360, 360, 360, 300])
        let last = try #require(result.last)
        #expect(last.remMinutes == nil)
    }

    @Test(arguments: [SleepSegment.Stage.deep, .rem])
    func sameNumberOfWakeDaysPrefersStages(stage: SleepSegment.Stage) {
        let records = [segment("a", 0, 0, 7), segment("a", 0, 12, 13), segment("b", 0, 0, 5, stage)]
        #expect(nights(records).map(\.asleepMinutes) == [300])
    }

    @Test func onlyTodayAndPreviousThirteenWakeDaysDeterminePriority() {
        let recent = [segment("b", 13, -2, 6), segment("b", 0, 0, 5)]
        let older = [segment("a", 0, 0, 7, .deep), segment("a", 14, 0, 7), segment("a", 15, 0, 7)]
        #expect(nights(older + recent).map(\.asleepMinutes) == [420, 420, 480, 300])
    }

    @Test func fullTieIsIndependentOfSampleOrder() {
        let a = segment("a", 0, 0, 6)
        let b = segment("b", 0, 1, 8)
        #expect(nights([a, b]) == nights([b, a]))
        #expect(nights([a, b]).map(\.asleepMinutes) == [360])
    }

    @Test func stagePreferenceAlsoBreaksATieBetweenFallbacks() {
        let main = [segment("c", 1, 0, 6), segment("c", 2, 0, 6)]
        let others = [segment("a", 0, 0, 7), segment("b", 0, 0, 5), segment("b", 0, 2, 3, .rem)]
        let result = nights(main + others)
        #expect(result.map(\.asleepMinutes) == [360, 360, 300])
        #expect(result.last?.remMinutes == 60)
    }

    @Test func nestedSamplesDoNotShortenTheEndUsedForTheNextGap() {
        let records = [segment("a", 0, 0, 6), segment("a", 0, 1, 2, .deep), segment("a", 0, 8, 9)]
        #expect(nights(records).map(\.asleepMinutes) == [420])
    }

    @Test func anotherSourceCannotJoinSeparateSleepsOrChangeTheLongestRule() {
        let records = [segment("a", 1, 0, 6), segment("a", 0, 0, 2), segment("a", 0, 5, 9),
                       segment("b", 0, 1, 8)]
        #expect(nights(records).map(\.asleepMinutes) == [360, 240])
    }

    @Test func differentWakeDatesDoNotDuplicateOneNight() {
        let records = [segment("a", 0, -3, 6), segment("b", 0, -4, -1)]
        #expect(nights(records).map(\.asleepMinutes) == [540])
    }

    @Test func unfinishedSleepCannotExtendACompletedNight() {
        let records = [segment("a", 0, 15, 20), segment("a", 0, 20, 22)]
        #expect(nights(records).map(\.asleepMinutes) == [300])
        #expect(nights([segment("a", 0, 19, 23)]).isEmpty)
    }

    @Test func aFallbackDeviceDoesNotBorrowTheOtherDevicesBaseline() throws {
        let history = (1...7).map { segment("watch", $0, 0, 8) }
        func rest(_ source: String) throws -> RestLevel {
            let apple = nights(history + [segment(source, 0, 0, 5)]).map(\.metrics)
            let rows = MetricMerge.merge(apple: apple, oura: [], sources: MetricSources())
            let current = try #require(rows.last)
            return RestLevel.judge(metrics: rows, day: current.day)
        }
        #expect(try rest("watch") == .veryShort)
        #expect(try rest("other") == .unknown)
    }
}
