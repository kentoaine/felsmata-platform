import Foundation
import Testing
@testable import FELSMATA

struct MetricChartTests {
    private let calendar = Timestamp.planCalendar
    private let today = Timestamp.date(day: "2026-05-01", calendar: Timestamp.planCalendar) ?? .distantPast

    private func sample(_ age: Int, _ value: Double = 100) -> DayValue {
        DayValue(date: calendar.date(byAdding: .day, value: -age, to: today) ?? .distantPast, value: value)
    }

    private func chart(_ values: [DayValue], period: MetricChart.Period = .d30) -> MetricChart {
        MetricChart(values: values, period: period, now: today, calendar: calendar)
    }

    @Test func requiresSevenDistinctPriorDaysWithinTwoWeeks() throws {
        let values = (1...6).map { sample($0) } + [sample(6), sample(15, 900), sample(0, 400)]
        let short = chart(values)
        let point = try #require(short.points.last)
        #expect(point.range == nil)
        #expect(point.comparison(in: .d30, unit: "時間") == nil)
        #expect(short.bands.isEmpty)

        let enough = chart(values + [sample(14)])
        #expect(enough.points.last?.range == 95...105)
        #expect(enough.points.last?.value == 400)
    }

    @Test func leftEdgeUsesEarlierDaysWithoutPlottingThem() {
        let data = chart((29...43).map { sample($0) } + [sample(-1, 300)])
        #expect(data.points.count == 1)
        #expect(data.points.first?.date == sample(29).date)
        #expect(data.points.first?.range == 95...105)
    }

    @Test func calendarDaysAcrossDaylightSavingCountOnceEach() throws {
        var local = Calendar(identifier: .gregorian)
        local.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
        let now = try #require(local.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: 12)))
        let dates = try [0, 1, 2, 3, 4, 5, 6, 14].map { age in
            try #require(local.date(byAdding: .day, value: -age, to: now))
        }
        let data = MetricChart(values: dates.map { DayValue(date: $0, value: 20) }, period: .d30, now: now, calendar: local)
        #expect(data.points.count == 8)
        #expect(data.points.last?.range == 19...21)
    }

    @Test(arguments: [(MetricChart.Period.m3, 3), (.m6, 6), (.y1, 12)])
    func groupedPointUsesDailyVariationBeforeItsEntirePeriod(period: MetricChart.Period, span: Int) throws {
        let history = (0..<14).map { sample(span + $0, $0.isMultiple(of: 2) ? 10 : 30) }
        let values = history + [sample(span + 14, 500), sample(span - 1, 70), sample(0, 50)]
        let point = try #require(chart(values, period: period).points.last)
        #expect(point.date == today)
        #expect(point.value == 60)
        #expect(point.range == 10...30)
        #expect(point.comparison(in: period, unit: "ms") == nil)
    }

    @Test func insufficientHistoryBreaksTheBandButKeepsTheLine() {
        let data = chart((Array(0...7) + Array(16...23)).map { sample($0) })
        #expect(data.points.count == 16)
        #expect(data.bands.map { $0.map(\.id) } == [[16], [0]])
    }

    @Test func missingDaySeparatesAdjacentBands() {
        let data = chart((0...12).filter { $0 != 2 }.map { sample($0) })
        #expect(data.bands.map { $0.map(\.id) } == [[5, 4, 3], [1, 0]])
    }

    @Test func comparisonUsesTheUnitsAndIncludesBothBounds() {
        func label(_ value: Double, _ unit: String) -> String? {
            let point = MetricChart.Point(id: 0, date: today, value: value, range: 5...7)
            return point.comparison(in: .d30, unit: unit)?.label
        }
        #expect(label(8, "時間") == "いつもより長め")
        #expect(label(4, "分") == "いつもより短め")
        #expect(label(8, "回/分") == "いつもより高め")
        #expect(label(4, "ms") == "いつもより低め")
        #expect(label(5, "") == "いつもの範囲")
        #expect(label(7, "時間") == "いつもの範囲")
    }
}
