import SwiftUI
import Testing
import XCTest
@testable import FELSMATA

@MainActor
struct TodayNavigationTests {
    @Test(arguments: [false, true])
    func futureRowsReadTheDayActionAndDeadlineTogether(largeText: Bool) throws {
        let fixture = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: fixture.now)))
        store.plan = fixture.plan
        store.tasks = [fixture.task]
        let content = UpcomingView()
            .environment(store)
            .environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(content, height: 1800)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let labels = elements.compactMap(\.accessibilityLabel)
        #expect(labels.contains("明日、資料を作る、下書きをする（続き）"))
        #expect(labels.contains("1/2、資料を作る、図を直す"))
        #expect(labels.contains("1/4、締切、資料を作る"))
        #expect(!labels.contains("今日、資料を作る、下書きをする"))
    }

    @Test func homeCharacterOpensTheFourthTabWithoutStartingACall() async throws {
        let store = try #require(SampleData.store())
        store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 450, metricSources: MetricSources())
        try #require(store.profile?.needsAIIntroduction == true)
        let root = RootView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(root)
        defer { window.isHidden = true }
        func elements() -> [NSObject] { descendantAccessibilityElements(in: host.view) }
        try await waitUntil { elements().contains { $0.accessibilityLabel == "通話画面を開く" } }
        let tabs = try #require(subview(UITabBar.self, in: host.view))
        #expect(tabs.items?.compactMap(\.title) == ["ホーム", "コンディション", "タスク", "通話"])
        #expect(tabs.selectedItem?.title == "ホーム")
        #expect(!elements().contains { $0.accessibilityLabel?.hasPrefix("今日の余力") == true })
        let character = try #require(elements().first { $0.accessibilityLabel == "通話画面を開く" })
        #expect(character.accessibilityFrame.height >= 144)
        try #require(character.accessibilityActivate())
        #expect(store.tab == .call)
        #expect(!store.showsAIIntroduction && store.activeCall == nil)
        try await waitUntil { elements().contains { $0.accessibilityLabel == "通話を始める" } }
        #expect(tabs.selectedItem?.title == "通話")
        let phone = try #require(elements().first { $0.accessibilityLabel == "通話を始める" })
        #expect(phone.accessibilityFrame.height >= 44 && phone.accessibilityFrame.width >= 44)
        try #require(phone.accessibilityActivate())
        #expect(store.showsAIIntroduction && store.activeCall == nil)
        #expect(store.tab == .call)
    }

    @Test func confirmationsReplaceOpenConditionDetails() async throws {
        let store = try #require(SampleData.store())
        store.tab = .condition
        store.inbox = [InboxItem(id: UUID(), title: "手順を考える", symbol: "tray")]
        let root = RootView().environment(store).environment(\.accessibilityEnabled, true).environment(\.scenePhase, .active)
        let (window, host) = try mounted(root)
        defer { window.isHidden = true }
        func element(_ label: String) -> NSObject? {
            descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        try await waitUntil("コンディションに睡眠の行が出る") { element("睡眠") != nil }
        try #require(element("睡眠")?.accessibilityActivate() == true)
        try await waitUntil("睡眠の詳細が開く") { host.presentedViewController != nil }
        store.openConfirmations()
        try await waitUntil("詳細が閉じる") { host.presentedViewController == nil }
        #expect(store.tab == .home && store.showsConfirmations)
        try await waitUntil("確認の一覧が開く") { element("タスク候補") != nil }
    }

    @Test func tasksKeepsSettingsWithoutACallButton() async throws {
        let store = try #require(SampleData.store())
        store.tab = .tasks
        let view = TasksView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view)
        defer { window.isHidden = true }
        func labels() -> [String] { descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel) }
        try await waitUntil { labels().contains("設定") }
        #expect(labels().contains("タスク"))
        #expect(!labels().contains("通話を始める") && !labels().contains("通話画面を開く"))
    }

    @Test(arguments: [false, true])
    func capacityOpensTheSheetWithTheCurrentPlanReading(largeText: Bool) throws {
        let sample = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: sample.now)))
        store.plan = sample.plan
        store.plan?.capacity = PlanCapacity(level: "good", basis: ["self_good"], missing: [], uncertain: true)
        store.tab = .condition
        let strip = ConditionView()
            .environment(store)
            .environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(strip, height: 2400)
        defer { window.isHidden = true }
        let button = try #require(descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == "今日の余力、余裕あり（仮）" })
        #expect(button.accessibilityFrame.height >= 44)
        try #require(button.accessibilityActivate())
        #expect(store.showsCapacity)
        #expect(store.tab == .condition)
    }

    @Test(arguments: [false, true])
    func todayShowsTheConfirmationLinkOnlyForPendingDecisions(hasInbox: Bool) throws {
        let store = try #require(SampleData.store())
        if hasInbox { store.inbox = [InboxItem(id: UUID(), title: "手順を考える", symbol: "tray")] }
        let entry = VStack { TodayDecision(card: .clear(hasOpenTasks: false), showsIntroduction: .constant(false)) }
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(entry, height: 220)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let button = elements.first { $0.accessibilityLabel == "確認、1件" }
        #expect((button != nil) == hasInbox)
        #expect(!elements.contains { $0.accessibilityLabel == "確認、0件" })
        #expect(elements.contains { $0.accessibilityLabel == "いつものAIから始める" } == !hasInbox)
        #expect(!elements.contains { $0.accessibilityLabel == HomeCopy.addTask })
        #expect(elements.contains { $0.accessibilityLabel == "自分で追加する" } == !hasInbox)
        if let button {
            try #require(button.accessibilityActivate())
            #expect(store.showsConfirmations)
            #expect(store.tab == .home)
        } else {
            let add = try #require(elements.first { $0.accessibilityLabel == "自分で追加する" })
            try #require(add.accessibilityActivate())
            #expect(store.tab == .tasks)
        }
    }

    @Test func confirmationsStayBelowTheTaskShortcutWhenTodayIsClear() throws {
        let store = try #require(SampleData.store())
        store.inbox = [InboxItem(id: UUID(), title: "見直す", symbol: "tray")]
        let decision = VStack { TodayDecision(card: .clear(hasOpenTasks: true), showsIntroduction: .constant(false)) }
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(decision, height: 360)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let first = try #require(elements.first { $0.accessibilityLabel == HomeCopy.seeTasks })
        let pending = try #require(elements.first { $0.accessibilityLabel == "確認、1件" })
        #expect(first.accessibilityFrame.maxY <= pending.accessibilityFrame.minY)
        try #require(pending.accessibilityActivate())
        #expect(store.showsConfirmations)
    }

    @Test func deferringATeamOfferOnlyRemovesItFromToday() throws {
        let store = try #require(SampleData.store())
        let offer = TeamTaskDTO(id: UUID(), groupId: UUID(), groupName: "チーム", title: "調査", status: "todo")
        store.teamOffers = [offer]
        let entry = TeamOfferConfirmation(offer: offer)
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(entry, height: 320)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let decline = try #require(elements.first { $0.accessibilityLabel == "今日は見送る" })
        let accept = try #require(elements.first { $0.accessibilityLabel == "計画に入れる" })
        #expect(decline.accessibilityFrame.height >= 44 && accept.accessibilityFrame.height >= 44)
        try #require(decline.accessibilityActivate())
        #expect(store.confirmations.team.isEmpty)
        #expect(store.teamOffers == [offer])
        #expect(store.tasks.isEmpty)
    }

    @Test func callItemsCanBeAdjustedBeforeAcceptingTheSelection() async throws {
        let store = try #require(SampleData.store())
        let call = CallDTO(id: UUID(), kind: "manual", startedAt: .now, summary: "")
        let items = ["準備する", "見直す"].map {
            CallItemDTO(id: UUID(), callId: call.id, itemGroup: "task", title: $0, detail: CallItemDetail())
        }
        let pending = PendingReview(call: call, items: items)
        store.pendingReviews = [pending]
        let entry = PendingCallConfirmation(pending: pending) { _ in Issue.record("選択だけで反映された") }
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(entry, height: 480)
        defer { window.isHidden = true }
        func element(_ label: String) -> NSObject? {
            host.view.layoutIfNeeded()
            return accessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        for count in [2, 1] {
            let changed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                element("\(count)件を反映") != nil
            }, object: nil)
            try #require(await XCTWaiter.fulfillment(of: [changed], timeout: 3) == .completed)
            #expect(element("見送る") != nil)
            if count == 2 { try #require(element("見直す")?.accessibilityActivate() == true) }
        }
        #expect(store.pendingReviews == [pending])
        #expect(store.activeCall == nil)
    }
}
