import Foundation
import Testing
@testable import FELSMATA

struct CallEventTitleTests {
    private let day = Date(timeIntervalSince1970: 1_800_000_000)
    private var window: Range<Date> { day..<day.addingTimeInterval(2 * 86_400) }

    private func event(_ hour: Double, _ title: String, hours: Double = 1, noTaskOnly: Bool? = nil) -> BusyInterval {
        BusyInterval(start: day.addingTimeInterval(hour * 3600), end: day.addingTimeInterval((hour + hours) * 3600), title: title, noTaskOnly: noTaskOnly)
    }

    @Test func titlesFollowTheOrderOfTheDayAndStayInsideTwoDays() {
        let events = [event(30, "翌日の講義"), event(2, "ゼミ"), event(-1, "前日からの実験", hours: 2), event(-3, "前日の会議"), event(48, "明後日の予定"),
                      event(5, "生活の時間帯", noTaskOnly: true), event(6, "長さのない予定", hours: 0), event(7, " \n")]
        #expect(CallEventTitle.select(from: events, in: window) == [
            CallEventTitle(start: day.addingTimeInterval(-3600), title: "前日からの実験"),
            CallEventTitle(start: day.addingTimeInterval(2 * 3600), title: "ゼミ"),
            CallEventTitle(start: day.addingTimeInterval(30 * 3600), title: "翌日の講義"),
        ])
    }

    @Test func longTitlesAreCutAndTheListStopsAtTheLimitOfTheServer() throws {
        let long = event(1, "  " + String(repeating: "🎨", count: 30))
        let titles = CallEventTitle.select(from: [long] + (0..<50).map { event(2 + Double($0) / 4, "予定\($0)") }, in: window)
        #expect(titles.count == CallEventTitle.limit)
        #expect(titles.first?.title == String(repeating: "🎨", count: 20))
        #expect(titles.last?.title == "予定38")
        let body = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(titles[1])) as? [String: String])
        #expect(body == ["start": Timestamp.format(day.addingTimeInterval(2 * 3600)), "title": "予定0"])
    }
}
