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
    func emptyHomeKeepsTheCardAboveConfirmationsOrTheAgentEntry(hasInbox: Bool) async throws {
        let fixture = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: fixture.now)))
        store.plan = fixture.plan
        store.plan?.decision = DayDecision(next: .clear)
        if hasInbox { store.inbox = [InboxItem(id: UUID(), title: "手順を考える", symbol: "tray")] }
        let view = HomeView().environment(store).environment(\.accessibilityEnabled, true).environment(\.scenePhase, .active)
        let (window, host) = try mounted(view)
        defer { window.isHidden = true }
        let elements = descendantAccessibilityElements(in: host.view)
        let button = elements.first { $0.accessibilityLabel == "確認、1件" }
        let add = try #require(elements.first { $0.accessibilityLabel == HomeCopy.addTask })
        #expect((button != nil) == hasInbox)
        #expect(!elements.contains { $0.accessibilityLabel == "確認、0件" })
        #expect(elements.contains { $0.accessibilityLabel == "いつものAIから始める" } == !hasInbox)
        if let button {
            #expect(add.accessibilityFrame.maxY <= button.accessibilityFrame.minY)
            try #require(button.accessibilityActivate())
            #expect(store.showsConfirmations)
            #expect(store.tab == .home)
        } else {
            let agent = try #require(elements.first { $0.accessibilityLabel == "いつものAIから始める" })
            #expect(add.accessibilityFrame.maxY <= agent.accessibilityFrame.minY)
            try #require(agent.accessibilityActivate())
            try await waitUntil {
                guard let sheet = host.presentedViewController?.view else { return false }
                return descendantAccessibilityElements(in: sheet).contains { $0.accessibilityLabel == "AIの利用を確認" }
            }
            #expect(store.tab == .home && !store.showsConfirmations)
        }
    }

    @Test func confirmationsStayBelowTheTaskShortcutWhenTodayIsClear() throws {
        let fixture = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: fixture.now)))
        store.plan = fixture.plan
        store.plan?.decision = DayDecision(next: .clear)
        store.tasks = [fixture.task]
        store.inbox = [InboxItem(id: UUID(), title: "見直す", symbol: "tray")]
        let view = HomeView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 1400)
        defer { window.isHidden = true }
        let elements = descendantAccessibilityElements(in: host.view)
        let first = try #require(elements.first { $0.accessibilityLabel == HomeCopy.seeTasks })
        let pending = try #require(elements.first { $0.accessibilityLabel == "確認、1件" })
        #expect(first.accessibilityFrame.maxY <= pending.accessibilityFrame.minY)
        try #require(pending.accessibilityActivate())
        #expect(store.showsConfirmations)
    }

    @Test(arguments: [false, true])
    func homeShowsEveryRowWithOneSelectionBetweenTheActionAndTheOutlook(largeText: Bool) throws {
        let (now, task, plan) = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: now)))
        let action = try #require(task.actions.first)
        let start = now.timeIntervalSince1970 * 1000
        let piece = DayDecision.Piece(actionId: action.id, taskId: task.id, title: action.title, start: start, end: start + 900_000)
        store.plan = plan
        store.plan?.decision = DayDecision(blocks: [piece], next: .start(piece))
        store.tasks = [task]
        store.inbox = [InboxItem(id: UUID(), title: "見直す", symbol: "tray")]
        let night = now.addingTimeInterval(8 * 3600)
        store.timeline = [
            Slot(time: "9:00", kind: .fixed, name: "朝の予定", span: now.addingTimeInterval(-6 * 3600)..<now.addingTimeInterval(-5 * 3600)),
            Slot(time: "14:30", kind: .fixed, name: "午後の予定", span: now.addingTimeInterval(-1800)..<now.addingTimeInterval(1800)),
            Slot(time: "15:00", kind: .task, name: action.title, span: now..<now.addingTimeInterval(900), target: piece.target),
            Slot(time: "15:15", kind: .rest, name: "休憩", span: now.addingTimeInterval(900)..<now.addingTimeInterval(1800)),
            Slot(time: "23:00", kind: .sleep, name: "就寝", span: night..<night),
        ]
        let view = HomeView().environment(store).environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(view, height: 4000)
        defer { window.isHidden = true }
        let elements = descendantAccessibilityElements(in: host.view)
        let rows = try store.timeline.map { slot in
            try #require(elements.first { $0.accessibilityLabel?.contains(slot.time) == true })
        }
        #expect(rows.filter { $0.accessibilityTraits.contains(.selected) } == [rows[2]])
        #expect(rows[2].accessibilityTraits.contains(.button))
        #expect(rows[2].accessibilityLabel?.contains(action.title) == true)
        #expect(rows[2].accessibilityValue == "案")
        let header = try #require(elements.first { $0.accessibilityLabel == "今日のタイムライン" })
        let character = try #require(elements.first { $0.accessibilityLabel == "通話画面を開く" })
        let button = try #require(elements.first { $0.accessibilityLabel == HomeCopy.start })
        let pending = try #require(elements.first { $0.accessibilityLabel == "確認、1件" })
        let outlook = try #require(elements.first { $0.accessibilityLabel == "これから" })
        let sequence = [character, button, pending, header] + rows + [outlook]
        func displayPixel(_ value: CGFloat) -> CGFloat { (value * window.traitCollection.displayScale).rounded() }
        for (previous, next) in zip(sequence, sequence.dropFirst()) {
            #expect(displayPixel(previous.accessibilityFrame.maxY) <= displayPixel(next.accessibilityFrame.minY))
        }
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
