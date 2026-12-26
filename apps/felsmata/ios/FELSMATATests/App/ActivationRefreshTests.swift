import Foundation
import Testing
@testable import FELSMATA

struct ActivationRefreshTests {
    @Test func sameDayRefreshRequiresMoreThanFiveMinutes() {
        let lastRefresh = TestDay.at(12)
        let fiveMinutesLater = TestDay.at(12, 5)
        #expect(!AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: fiveMinutesLater, calendar: TestDay.tokyo))
        #expect(AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: fiveMinutesLater.addingTimeInterval(1), calendar: TestDay.tokyo))
    }

    @Test func refreshesAcrossMidnightAfterFourMinutes() {
        #expect(AppModel.shouldRefreshOnActivation(lastRefresh: TestDay.at(23, 58), now: TestDay.at(0, 2, day: 8), calendar: TestDay.tokyo))
    }

    @Test @MainActor func coalescesDayChangeAndActivationWhileRefreshing() async {
        let refresh = LifecycleRefresh()
        var starts = 0
        let midnight = TestDay.at(0, day: 8)
        let later = midnight.addingTimeInterval(301)
        let first = refresh.start(.dayChanged, now: midnight) { starts += 1 }
        let second = refresh.start(.activation, now: later) { starts += 1 }
        #expect(first != nil && first == second)
        await second?.value
        #expect(starts == 1)
        await refresh.start(.dayChanged, now: midnight) { starts += 1 }?.value
        await refresh.start(.activation, now: later) { starts += 1 }?.value
        #expect(starts == 2)
    }
}
