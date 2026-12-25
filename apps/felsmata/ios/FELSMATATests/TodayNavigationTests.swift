import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
extension TaskListingTests {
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

    @Test(arguments: [AppTab.home, .tasks])
    func bothCharactersUseTheSameCallConsentEntry(tab: AppTab) throws {
        let store = try #require(SampleData.store())
        store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 450, metricSources: MetricSources())
        store.tab = tab
        try #require(store.profile?.needsAIIntroduction == true)
        let header = ScreenHeader(title: "見本", date: tab == .home ? "今日" : nil)
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(header, height: 160)
        defer { window.isHidden = true }
        let buttons = accessibilityElements(in: host.view).filter { $0.accessibilityLabel == "通話を始める" }
        #expect(buttons.count == 1)
        let button = try #require(buttons.first)
        #expect(button.accessibilityFrame.height >= 44 && button.accessibilityFrame.width >= 44)
        try #require(button.accessibilityActivate())
        #expect(store.showsAIIntroduction)
        #expect(store.activeCall == nil)
        #expect(store.tab == tab)
    }

    @Test(arguments: [false, true])
    func capacityOpensTheSheetWithTheCurrentPlanReading(largeText: Bool) throws {
        let sample = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: sample.now)))
        store.plan = sample.plan
        store.plan?.capacity = PlanCapacity(level: "good", basis: ["self_good"], missing: [], uncertain: true)
        let strip = CapacityStrip()
            .environment(store)
            .environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(strip, height: 300)
        defer { window.isHidden = true }
        let button = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel == "今日の余力、余裕あり（仮）" })
        #expect(button.accessibilityFrame.height >= 44)
        try #require(button.accessibilityActivate())
        #expect(store.showsCapacity)
        #expect(store.tab == .home)
    }

    @Test(arguments: [false, true])
    func todayShowsTheConfirmationLinkOnlyForPendingDecisions(hasInbox: Bool) throws {
        let store = try #require(SampleData.store())
        if hasInbox { store.inbox = [InboxItem(id: UUID(), title: "手順を考える", symbol: "tray")] }
        let entry = TodayConfirmations(card: .clear(hasOpenTasks: false), showsIntroduction: .constant(false))
            .environment(store)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(entry, height: 120)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let button = elements.first { $0.accessibilityLabel == "確認、1件" }
        #expect((button != nil) == hasInbox)
        #expect(!elements.contains { $0.accessibilityLabel == "確認、0件" })
        #expect(elements.contains { $0.accessibilityLabel == "いつものAIから始める" } == !hasInbox)
        if let button {
            try #require(button.accessibilityActivate())
            #expect(store.showsConfirmations)
            #expect(store.tab == .home)
        }
    }
}
