import Foundation
import SwiftUI
import Testing
import XCTest
@testable import FELSMATA

struct TaskListingTests {
    private let now = Date(timeIntervalSince1970: 0)
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
        return calendar
    }()
    private let categories = [
        CategoryDTO(id: UUID(), name: "仕事", color: Theme.categoryPalette[0], position: 0),
        CategoryDTO(id: UUID(), name: "家事", color: Theme.categoryPalette[1], position: 1),
    ]

    private func taskRow(_ title: String = "", category: CategoryDTO? = nil, status: String = "open",
                         actions: [Bool] = [], due: Date? = nil, completedAt: Date? = nil) -> TaskDTO {
        let id = UUID()
        return TaskDTO(
            id: id, categoryId: category?.id, title: title, goal: "", dueAt: due, load: "normal",
            status: status, source: "manual", createdAt: now, completedAt: completedAt,
            fmTaskNodes: actions.enumerated().map { index, done in
                TaskNode(id: UUID(), title: "手順", isAction: true, position: index, doneAt: done ? now : nil)
            }
        )
    }

    private func task(_ title: String = "", category: CategoryDTO? = nil, status: String = "open",
                      actions: [Bool] = [], due: Date? = nil, completedAt: Date? = nil, planned: Bool = false) -> TaskItem {
        let row = taskRow(title, category: category, status: status, actions: actions, due: due, completedAt: completedAt)
        return TaskMapping.item(row, categories: categories, plannedToday: planned ? [row.id] : [])
    }

    private func listing(_ tasks: [TaskItem], category: String? = nil, state: TaskState? = nil,
                         retained: TaskListing.CardPosition? = nil) -> TaskListing {
        TaskListing(tasks: tasks, category: category, state: state, now: now, calendar: calendar, retained: retained)
    }

    @Test func inboxSymbolDistinguishesTeamFromUnknownSources() {
        #expect(TaskMapping.inboxSymbol(source: "team") == "person.2")
        #expect(TaskMapping.inboxSymbol(source: "unknown") == "plus")
    }

    @MainActor private func mounted<Content: View>(_ view: Content, height: CGFloat) throws -> (UIWindow, UIViewController) {
        let host = UIHostingController(rootView: view)
        host.safeAreaRegions = []
        host.view.frame = CGRect(x: 0, y: 0, width: 375, height: height)
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.addSubview(host.view)
        window.isHidden = false
        host.view.layoutIfNeeded()
        return (window, host)
    }

    @MainActor @Test(arguments: [false, true])
    func completedCardActionsRespectRedecomposition(busy: Bool) throws {
        let store = try #require(SampleData.store())
        let item = task("確認済み", status: "done")
        store.tasks = [item]
        if busy { store.editingTrees.insert(item.id) }
        let card = TaskCard(task: item, isOpen: false, undo: item.actionsToReopen(retained: nil),
                            swipe: .constant(.closed), toggle: {}, retain: {})
        let view = card.environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 160)
        defer { window.isHidden = true }
        let header = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel?.contains(item.title) == true })
        let names = header.accessibilityCustomActions?.map(\.name) ?? []
        #expect(names.contains("未完了に戻す") == !busy)
        #expect(names.contains("削除") == !busy)
        #expect(!names.contains("完了にする"))
    }

    @MainActor @Test(arguments: [2, 16, 46], [570, 640])
    func expandingTheBottomCardRevealsItsActions(actionCount: Int, height: CGFloat) async throws {
        let store = try #require(SampleData.store())
        var bottom = task("提出の確認")
        let goal = TaskNode(id: UUID(), title: "見直し", doneCriteria: "全ページを読んだ。", isAction: false, position: 0)
        bottom.nodes = [goal] + (0..<actionCount).map { index in
            TaskNode(id: UUID(), parentId: goal.id, title: "手順", isAction: true, position: index)
        }
        store.tasks = [task("準備"), task("整理"), task("作成"), bottom]

        func configured<Content: View>(_ content: Content) -> some View {
            content.environment(store).dynamicTypeSize(.large).environment(\.accessibilityEnabled, true)
        }

        let bottomID = bottom.id
        weak var bottomView: UIView?
        let list = TasksView { card in
            if card.task.id == bottomID {
                CardAccessibilityHost(content: configured(card)) { bottomView = $0 }
            } else { card }
        }
        var reader: ScrollViewProxy?
        var phase = ScrollPhase.idle
        let (window, host) = try mounted(ScrollViewReader { proxy in
            configured(list)
                .onAppear { reader = proxy }
                .onScrollPhaseChange { _, next in phase = next }
        }, height: height)
        defer { window.isHidden = true }

        let input = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel == "詳しく追加" })
        let inputTop = input.accessibilityFrame.minY
        try #require(inputTop > 0)
        func displayPixel(_ value: CGFloat) -> CGFloat { (value * window.traitCollection.displayScale).rounded() }
        func fullyVisible(_ element: NSObject) -> Bool {
            let frame = element.accessibilityFrame
            return !frame.isEmpty && displayPixel(frame.minX) >= 0 && displayPixel(frame.maxX) <= displayPixel(host.view.bounds.width)
                && displayPixel(frame.minY) >= 0 && displayPixel(frame.maxY) <= displayPixel(inputTop)
        }

        let card = try #require(bottomView)
        let collapsed = accessibilityElements(in: card)
        #expect(!collapsed.contains { $0.accessibilityLabel?.contains("手順") == true })
        let header = try #require(collapsed.first { $0.accessibilityLabel?.contains(bottom.title) == true })
        #expect(header.accessibilityCustomActions?.contains { $0.name == "完了にする" } == true)
        #expect(header.accessibilityCustomActions?.contains { $0.name == "削除" } == true)
        let initialTop = header.accessibilityFrame.minY
        try #require(fullyVisible(header))
        try #require(header.accessibilityActivate())

        let fitsEntireCard = actionCount == 2
        func waitForVisible(_ label: String) async throws {
            let revealed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                guard phase == .idle, card.layer.presentation()?.bounds == card.bounds else { return false }
                return accessibilityElements(in: card).first { $0.accessibilityLabel == label }.map(fullyVisible) == true
            }, object: nil)
            let result = await XCTWaiter.fulfillment(of: [revealed], timeout: 3)
            try #require(result == .completed, "スクロール停止後に「\(label)」全体が入力欄の上に表示されること")
        }
        try await waitForVisible(fitsEntireCard ? "分け直す" : "手順")

        try #require(card.window === window)
        let expanded = accessibilityElements(in: card)
        let openHeader = try #require(expanded.first { $0.accessibilityLabel?.contains(bottom.title) == true })
        #expect(openHeader.accessibilityCustomActions?.contains { $0.name == "完了にする" } == true)
        #expect(openHeader.accessibilityCustomActions?.contains { $0.name == "削除" } == true)
        let goalLabel = try #require(expanded.first { $0.accessibilityLabel?.contains("見直し") == true })
        #expect(openHeader.accessibilityFrame.minY < initialTop)
        #expect(fullyVisible(openHeader))
        #expect(fullyVisible(goalLabel))
        let actions = expanded.filter { $0.accessibilityLabel == "手順" }
        try #require(actions.count == actionCount)
        for action in actions.prefix(fitsEntireCard ? actionCount : 1) { #expect(fullyVisible(action)) }
        if fitsEntireCard {
            let starts = expanded.filter { $0.accessibilityLabel == "取り組む" }
            #expect(starts.count == actionCount)
            for start in starts { #expect(fullyVisible(start)) }
        } else {
            let proxy = try #require(reader)
            proxy.scrollTo(bottomID, anchor: .bottom)
            try await waitForVisible("分け直す")
            proxy.scrollTo(bottomID, anchor: .top)
            try await waitForVisible("手順")
            #expect(fullyVisible(openHeader))
        }

        try #require(openHeader.accessibilityActivate())
        host.view.layoutIfNeeded()
        let closed = accessibilityElements(in: card)
        #expect(closed.contains { $0.accessibilityLabel?.contains(bottom.title) == true })
        #expect(!closed.contains { $0.accessibilityLabel?.contains("手順") == true })
    }

    private struct CardAccessibilityHost<Content: View>: UIViewControllerRepresentable {
        let content: Content
        let onMount: (UIView) -> Void

        func makeUIViewController(context: Context) -> UIHostingController<Content> {
            let host = UIHostingController(rootView: content)
            host.safeAreaRegions = []
            onMount(host.view)
            return host
        }

        func updateUIViewController(_ host: UIHostingController<Content>, context: Context) {
            host.rootView = content
        }

        func sizeThatFits(_ proposal: ProposedViewSize, uiViewController host: UIHostingController<Content>,
                          context: Context) -> CGSize? {
            guard let width = proposal.width, width.isFinite else { return nil }
            return host.sizeThatFits(in: CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
        }
    }

    @MainActor private func accessibilityElements(in view: UIView) -> [NSObject] {
        (view.accessibilityElements as? [NSObject] ?? []).filter(\.isAccessibilityElement)
    }

    @Test func stateUsesTaskStatusAndActionCompletion() {
        #expect(task().state == .notStarted)
        #expect(task(actions: [false, false]).state == .notStarted)
        #expect(task(actions: [false, true]).state == .inProgress)
        #expect(task(actions: [true, true]).state == .done)
        #expect(task(status: "done").state == .done)
        #expect(task(status: "done", actions: [true, false]).state == .done)
    }

    @MainActor @Test func openTasksAndCompletedCountUseTheMappedState() throws {
        let store = try #require(SampleData.store())
        let empty = task()
        let active = task(actions: [false, true])
        let completedActions = task(actions: [true, true])
        let completedStatus = task(status: "done")
        store.tasks = [empty, active, completedActions, completedStatus]

        #expect(!empty.isDone)
        #expect(completedActions.isDone)
        #expect(completedStatus.isDone)
        #expect(completedStatus.actionsToReopen(retained: nil) == [])
        #expect(store.openTasks == [empty, active])
        let completed = listing(store.tasks, state: .done)
        #expect(completed.count(for: .done) == 2)
        #expect(completed.sections.flatMap(\.tasks) == [completedActions, completedStatus])
    }

    @Test func uncheckingAActionReopensAServerCompletedTask() throws {
        let previous = now.addingTimeInterval(-3600)
        var completed = task(status: "done", actions: [false, true], completedAt: previous)
        let action = try #require(completed.actions.first)
        #expect(action.done)
        completed.setAction(action.id, done: true, now: now)
        #expect(completed.completedAt == previous)
        completed.setAction(action.id, done: false)
        #expect(!completed.isDone)
        #expect(completed.state == .inProgress)
        #expect(completed.completedAt == nil)
        completed.setAction(action.id, done: true, now: now)
        #expect(completed.isDone)
        #expect(completed.completedAt == now)
    }

    @Test func categoryAndStateFilterRowsWhileChipCountsCoverTheWholeCategory() {
        let work = categories[0]
        let home = categories[1]
        let active = task("実行中", category: work, actions: [true, false])
        let doneToday = task("今日の完了", category: work, status: "done", due: now, completedAt: now)
        let doneUndated = task("期限なしの完了", category: work, status: "done")
        let tasks = [task(category: work), active, doneUndated, doneToday,
                     task(category: home, actions: [true, false]), task(status: "done")]
        let filtered = listing(tasks, category: work.name, state: .inProgress)

        #expect(filtered.sections.map(\.kind) == [.soon])
        #expect(filtered.sections.flatMap(\.tasks) == [active])
        #expect(filtered.count(for: .notStarted) == 1)
        #expect(filtered.count(for: .inProgress) == 1)
        #expect(filtered.count(for: .done) == 2)

        let completed = listing(tasks, category: work.name, state: .done)
        #expect(completed.sections.map(\.kind) == [.done])
        #expect(completed.sections.flatMap(\.tasks) == [doneToday, doneUndated])
        #expect(listing(tasks).count(for: .done) == 3)
        #expect(listing(tasks, category: home.name, state: .done).sections.isEmpty)
        #expect(listing([]).sections.isEmpty)
    }

    @Test func withinASectionProgressComesFirstThenDeadlineWithUndatedTasksLast() {
        let earlier = now.addingTimeInterval(172_800)
        let later = now.addingTimeInterval(259_200)
        let progressLater = task("執筆", actions: [true, false], due: later)
        let progressEarlier = task("準備", actions: [false, true], due: earlier)
        let firstTied = task("確認", due: earlier)
        let secondTied = task("連絡", due: earlier)
        let undated = task("整理")
        let tasks = [undated, firstTied, progressLater, secondTied, progressEarlier]

        #expect(listing(tasks).sections.flatMap(\.tasks) == [progressEarlier, progressLater, firstTied, secondTied, undated])
    }

    @Test func selectingCompletedRevealsCardsEvenAfterCollapsingTheSection() {
        var filter = TaskListFilter()
        #expect(!filter.showsCards(in: .done))
        #expect(filter.showsCards(in: .today))
        filter.state = .done
        #expect(filter.showsCards(in: .done))
        filter.showsCompleted = false
        #expect(!filter.showsCards(in: .done))
        filter.state = .inProgress
        filter.state = .done
        #expect(filter.showsCards(in: .done))
    }

    @Test(arguments: [false, true], [[false], [true, false], [false, true]])
    func lastActionKeepsItsPlaceAndCanBeUnchecked(planned: Bool, actions: [Bool]) throws {
        let sectionKind: TaskListing.Kind = planned ? .today : .soon
        let before = task("先", actions: actions, planned: planned)
        var card = task("対象", category: categories[0], actions: actions, planned: planned)
        let after = task("後", actions: actions, planned: planned)
        let state = card.state
        let section = try #require(listing([before, card, after], state: state).sections.first)
        let position = try #require(section.position(of: card))
        let action = try #require(card.actions.first(where: { !$0.done }))
        #expect(card.actionsToReopen(retained: position) == nil)
        #expect(listing([before, card, after], retained: position).displayedCompletion == nil)

        card.setAction(action.id, done: true)
        #expect(card.actionsToReopen(retained: position) == [action.id])
        let other = task(status: "done", actions: [true, true])
        let last = try #require(other.actions.last)
        #expect(other.actionsToReopen(retained: position) == [last.id])
        card.isPlannedToday = false
        let tasks = [before, card, after]
        for selection: TaskState? in [nil, state] {
            let retained = listing(tasks, state: selection, retained: position)
            #expect(retained.displayedCompletion == position)
            #expect(retained.sections.map(\.kind) == [sectionKind])
            #expect(retained.sections.first?.tasks == [before, card, after])
            #expect(retained.count(for: .done) == 1)
            #expect(retained.count(for: state) == 2)
        }
        #expect(listing(tasks, state: .done, retained: position).sections.map(\.tasks) == [[card]])
        #expect(listing(tasks, category: categories[1].name, retained: position).sections.isEmpty)
        #expect(listing(tasks, state: state).sections.first?.tasks == [before, after])
        #expect(listing(tasks).sections.last?.kind == .done)

        card.setAction(action.id, done: false)
        let undone = listing([before, card, after], state: state, retained: position)
        #expect(undone.displayedCompletion == nil)
        #expect(undone.sections.flatMap(\.tasks).filter { $0.id == card.id } == [card])
        #expect(undone.count(for: .done) == 0)
    }

    @Test func completedSectionOrdersByCompletionTimeWithMissingDatesLast() throws {
        let earlier = now.addingTimeInterval(-3600)
        var latest = task("直近", actions: [false, false], due: now)
        let first = try #require(latest.actions.first(where: { !$0.done }))
        latest.setAction(first.id, done: true, now: earlier)
        #expect(latest.completedAt == nil)
        let last = try #require(latest.actions.first(where: { !$0.done }))
        latest.setAction(last.id, done: true, now: now)
        let previous = task("以前", status: "done", due: earlier, completedAt: earlier)
        let missing = task("完了日時なし", actions: [true], due: earlier)
        let result = listing([missing, previous, latest], state: .done)
        #expect(result.sections.map(\.tasks) == [[latest, previous, missing]])
    }

    @Test func stateChipsAnnounceTheCountForEachStateInTheSelectedCategory() {
        let work = categories[0]
        let tasks = [task(category: work), task(category: work),
                     task(category: work, actions: [true, false]), task(status: "done")]
        let result = listing(tasks, category: work.name, state: .inProgress)
        let labels = TaskState.allCases.map { $0.accessibilityLabel(countDescription: result.countDescription(for: $0)) }

        #expect(labels == ["未着手、2件", "実行中、1件", "完了、0件"])
    }

    @Test func completedPageLimitCountsServerStatusBeforeCategoryFiltering() {
        let work = categories[0]
        let home = categories[1]
        let workRows = (0..<29).map { _ in taskRow(category: work, status: "done") }
        let derived = taskRow(category: home, actions: [true, true])

        func loadedListing(_ rows: [TaskDTO], category: String? = nil) -> TaskListing {
            let response = TasksResponse(categories: categories, tasks: rows)
            let items = rows.map { TaskMapping.item($0, categories: categories, plannedToday: []) }
            return TaskListing(tasks: items, category: category, state: .done, now: now,
                               completedPageIsFull: response.completedPageIsFull)
        }

        let exact = loadedListing(workRows + [derived])
        #expect(exact.countText(for: .done) == "30")
        #expect(exact.countDescription(for: .done) == "30件")

        let fullRows = workRows + [taskRow(category: home, status: "done")]
        let full = loadedListing(fullRows)
        #expect(full.countText(for: .done) == "30+")
        #expect(full.countDescription(for: .done) == "30件以上")
        #expect(full.countText(for: .inProgress) == "0")
        #expect(loadedListing(fullRows + [derived]).countText(for: .done) == "31+")

        let filtered = loadedListing(fullRows, category: home.name)
        #expect(filtered.countText(for: .done) == "1")
        #expect(filtered.countDescription(for: .done) == "読み込み済み1件")
        let allWork = loadedListing(workRows + [taskRow(category: work, status: "done")], category: work.name)
        #expect(allWork.countText(for: .done) == "30+")
    }

    @Test func localMidnightSeparatesTodayAndSoonAndPlannedTasksStayInToday() throws {
        let today = calendar.startOfDay(for: now)
        let tomorrow = try #require(calendar.date(byAdding: .day, value: 1, to: today))
        let overdue = task("前日", due: today.addingTimeInterval(-1))
        let tonight = task("当日", due: tomorrow.addingTimeInterval(-1))
        let midnight = task("翌日", due: tomorrow)
        let planned = task("予定あり", planned: true)
        let undated = task("予定なし")
        let done = task(status: "done", due: today)
        let result = listing([midnight, planned, undated, tonight, done, overdue])

        #expect(result.sections.map(\.kind) == [.today, .soon, .done])
        #expect(result.sections.map(\.tasks) == [[overdue, tonight, planned], [midnight, undated], [done]])
        let nextDay = TaskListing(tasks: [midnight], category: nil, state: nil, now: tomorrow, calendar: calendar)
        #expect(nextDay.sections.map(\.kind) == [.today])
    }
}
