import Foundation
import Testing
import UserNotifications
@testable import FELSMATA

@MainActor
struct ReminderAccessTests {
    @Test func launchRegistersAllReminderActionsTogether() {
        let categories = FocusReminders.categories
        #expect(Set(categories.map(\.identifier)) == [FocusReminders.category, EventEnd.prefix, PlaceSuggestion.categoryID])
        func actions(_ id: String) -> [String]? {
            categories.first { $0.identifier == id }?.actions.map(\.identifier)
        }
        #expect(actions(FocusReminders.category) == [FocusReminders.startAction, FocusReminders.callAction, FocusReminders.declineAction])
        let focus = categories.first { $0.identifier == FocusReminders.category }
        #expect(focus?.actions.map(\.title) == ["始める", "電話で相談", "今はしない"])
        #expect(focus?.actions.allSatisfy { $0.options.contains(.foreground) } == true)
        #expect(actions(EventEnd.prefix) == ["add", "call", "none"])
        #expect(actions(PlaceSuggestion.categoryID) == ["accepted", "declined"])
    }

    @Test(arguments: [
        (UNAuthorizationStatus.notDetermined, false, "未設定"),
        (.denied, false, "オフ"),
        (.authorized, true, "許可済み"),
        (.provisional, true, "静かに配信"),
        (.ephemeral, true, "一時的に許可"),
    ])
    func settingsReflectDelivery(status: UNAuthorizationStatus, delivers: Bool, label: String) async {
        var requested = 0
        let access = ReminderAccess(read: { status }, request: { requested += 1; return false })
        #expect(await access.update(.check) == false)
        #expect(access.status?.reminderStatus == label)
        #expect(status.canDeliverReminders == delivers)
        if status != .notDetermined {
            #expect(await access.update(.request) == false)
            #expect(await access.update(.plannedTask) == false)
        }
        #expect(requested == 0)
    }

    @Test func dialogAndSettingsReturnOnlyRescheduleWhenDeliveryBecomesPossible() async {
        var status = UNAuthorizationStatus.notDetermined
        var requests = 0
        let access = ReminderAccess(read: { status }, request: {
            requests += 1
            status = .authorized
            return true
        })
        #expect(await access.update(.check) == false)
        #expect(requests == 0)
        #expect(await access.update(.request))
        #expect(access.status == .authorized)
        #expect(await access.update(.check) == false)
        status = .denied
        #expect(await access.update(.check) == false)
        #expect(await access.update(.request) == false)
        status = .authorized
        #expect(await access.update(.check))
        #expect(await access.update(.check) == false)
        #expect(requests == 1)
    }

    @Test func plannedTaskAsksOnceAcrossLaunchesAndCanStillBeEnabledExplicitly() async throws {
        let key = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: key))
        defer { defaults.removePersistentDomain(forName: key) }
        var requests = 0
        var status = UNAuthorizationStatus.notDetermined
        func launch() -> ReminderAccess {
            ReminderAccess(defaults: defaults, read: { status }, request: {
                requests += 1
                if requests == 1 { throw URLError(.unknown) }
                status = .authorized
                return true
            })
        }
        let first = launch()
        #expect(await first.update(.plannedTask) == false)
        #expect(first.requestFailed)
        let next = launch()
        #expect(await next.update(.plannedTask) == false)
        #expect(requests == 1)
        #expect(await next.update(.request))
        #expect(requests == 2)
    }

    @Test func overlappingActivationDoesNotPromptOrRescheduleTwice() async throws {
        let started = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        var status = UNAuthorizationStatus.notDetermined
        let access = ReminderAccess(read: { status }, request: {
            started.continuation.finish()
            for await _ in release.stream {}
            status = .authorized
            return true
        })
        let request = Task { await access.update(.request) }
        for await _ in started.stream {}
        #expect(await access.update(.check) == false)
        #expect(await access.update(.request) == false)
        release.continuation.finish()
        #expect(await request.value)
        #expect(await access.update(.check) == false)
    }

    @Test func onlyAcceptedTaskStartsPromptAfterReview() throws {
        let at = "2026-12-21T12:00:00+09:00"
        func item(_ group: String, detail: CallItemDetail) throws -> ReviewItem {
            try #require(ReviewItem(.init(id: UUID(), callId: UUID(), itemGroup: group, title: "資料", detail: detail)))
        }
        var task = try item("task", detail: .init(startAt: at))
        let change = try item("plan", detail: .init(startAt: at, taskId: UUID()))
        let rest = try item("plan", detail: .init(startAt: at, restMinutes: 20))
        let event = try item("plan", detail: .init(startAt: at, oneOff: .init(endAt: nil)))
        #expect(ReviewSelection([task]).latestPlannedStart == Timestamp.parse(at))
        #expect(ReviewSelection([change]).latestPlannedStart == Timestamp.parse(at))
        task.on = false
        #expect(ReviewSelection([task, rest, event]).latestPlannedStart == nil)
    }
}
