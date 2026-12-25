import SwiftUI
import Testing
import XCTest
@testable import FELSMATA

struct TaskInlineEditTests {
    @Test func titleUsesTrimmedUtf16LengthAndNeverTruncates() {
        let boundary = String(repeating: "𠮷", count: 60)
        #expect(TaskField.title.validated("") == nil)
        #expect(TaskField.title.validated(" \n　") == nil)
        #expect(TaskField.title.validated("  \(boundary)\n") == boundary)
        #expect(TaskField.title.validated(boundary + "字") == nil)
    }

    @Test func changingTheDayKeepsLocalTimeOrDefaultsTo2359() throws {
        let calendar = Timestamp.planCalendar
        let day = try #require(Timestamp.parse("2028-02-29T09:12:41+09:00"))
        let end = try #require(Timestamp.parse("2028-02-29T23:59:00+09:00"))
        #expect(TaskDeadline.date(on: day, calendar: calendar) == end)
        for time in ["23:59:00", "00:00:00", "17:30:15"] {
            let due = try #require(Timestamp.parse("2027-12-31T\(time)+09:00"))
            let result = TaskDeadline.date(on: day, preserving: due, calendar: calendar)
            #expect(result == Timestamp.parse("2028-02-29T\(time)+09:00"))
            #expect(TaskDeadline.date(on: nil, preserving: due, calendar: calendar) == nil)
        }
    }

    @Test func changingTheDayAcrossDaylightSavingUsesTheWallClock() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
        let previous = try #require(Timestamp.parse("2026-03-07T15:25:00-08:00"))
        let day = try #require(Timestamp.parse("2026-03-08T00:00:00-08:00"))
        #expect(TaskDeadline.date(on: day, preserving: previous, calendar: calendar) == Timestamp.parse("2026-03-08T15:25:00-07:00"))
        #expect(TaskDeadline.date(on: day, calendar: calendar) == Timestamp.parse("2026-03-08T23:59:00-07:00"))
    }

    @Test func taskPatchesOnlySendTheSelectedFieldAndEncodeAnExplicitNullForClearing() throws {
        func body(_ patch: TaskPatch) throws -> [String: Any] {
            try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(patch)) as? [String: Any])
        }
        let rename = try body(TaskPatch(title: "発表"))
        #expect(rename.count == 1 && rename["title"] as? String == "発表")
        let category = UUID()
        let change = try body(TaskPatch(categoryId: category))
        #expect(change.count == 1 && change["categoryId"] as? String == category.uuidString)
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let schedule = try body(.deadline(date))
        #expect(schedule.count == 1 && schedule["dueAt"] as? String == Timestamp.format(date))
        let clear = try body(.deadline(nil))
        #expect(clear.count == 1 && clear["dueAt"] is NSNull)
        let start = try body(.start(date))
        #expect(start.count == 1 && start["plannedAt"] as? String == Timestamp.format(date))
        let unscheduled = try body(.start(nil))
        #expect(unscheduled.count == 1 && unscheduled["plannedAt"] is NSNull)
        for patch in [TaskPatch(title: "発表"), .start(date), .start(nil), .deadline(nil)] {
            let data = try APIClient.encoder.encode(patch)
            let decoded = try APIClient.decoder.decode(TaskPatch.self, from: data)
            #expect(decoded.dueAt == patch.dueAt)
            #expect(decoded.plannedAt == patch.plannedAt)
        }
    }

    @MainActor @Test func startCanBeSetMovedAndRemovedIndependentlyOfDeadline() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let start = TaskStartTime.proposed(nil).addingTimeInterval(3600)
        let due = start.addingTimeInterval(86400)
        let draft = TaskAddDraft(title: "資料の図", hasDue: true, due: due, plannedAt: start)
        var created: UUID?
        try await store.addTask(draft.input(categoryID: nil)) { created = $0 }.value
        let id = try #require(created)
        let original = try #require(store.task(id))
        #expect(original.plannedAt == start)
        for date in [start.addingTimeInterval(3600), nil, start] {
            try await store.editTree(.root(.start(date)), in: id)
            await store.load()
            let result = try #require(store.task(id))
            #expect(result.plannedAt == date)
            #expect(result.dueAt == original.dueAt)
            #expect(result.nodes == original.nodes)
        }
    }

    @MainActor @Test func editingDoesNotOverwriteTheServerGoalActionsStartOrOtherFields() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.nextAction?.task)
        let original: TaskDTO = try await store.api.get("/v1/tasks/\(task.id)")
        try #require(!original.goal.isEmpty && original.dueAt != nil && original.plannedAt != nil)
        try await store.editTree(.root(TaskPatch(title: "構成案")), in: task.id)
        let renamed = try #require(store.task(task.id))
        #expect(renamed.title == "構成案")
        #expect(renamed.dueAt == original.dueAt)
        try await store.editTree(.root(.deadline(nil)), in: task.id)
        #expect(store.task(task.id)?.dueAt == nil)
        let date = try #require(Timestamp.parse("2027-03-10T18:45:00+09:00"))
        try await store.editTree(.root(.deadline(date)), in: task.id)
        await store.load()
        var expected = original
        expected.title = "構成案"
        expected.dueAt = date
        let saved: TaskDTO = try await store.api.get("/v1/tasks/\(task.id)")
        #expect(saved == expected)
        #expect(store.task(task.id)?.dueAt == date)
    }

    @MainActor @Test func invalidOrFailedRenameKeepsThePreviousTitle() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let task = try #require(store.nextAction?.task)
        let before = await server.requests
        for text in [" \n", String(repeating: "𠮷", count: 61)] {
            await #expect(throws: APIClient.Failure.server(status: 400, code: "invalid_input")) {
                try await store.editTree(.root(TaskPatch(title: text)), in: task.id)
            }
        }
        #expect(await server.requests == before)
        await server.disconnect()
        await #expect(throws: APIClient.Failure.offline) {
            try await store.editTree(.root(TaskPatch(title: "資料の整理")), in: task.id)
        }
        #expect(store.task(task.id)?.title == task.title)
        #expect(store.editingTrees.isEmpty)
    }

    @MainActor @Test func creatingAndReusingACategorySelectsItForAnExistingAndANewTask() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let task = try #require(store.nextAction?.task)
        let count = store.categories.count
        let name = String(repeating: "𠮷", count: 12)
        for invalid in ["  ", name + "字"] {
            await #expect(throws: APIClient.Failure.server(status: 400, code: "invalid_input")) {
                try await store.createCategory(invalid)
            }
        }
        let created = try await store.createCategory(" \(name) ")
        #expect(created.name == name)
        #expect(store.categories.count == count + 1)
        let response: TasksResponse = try await store.api.get("/v1/tasks")
        let row = try #require(response.categories.first { $0.id == created.serverID })
        #expect(row.color == Theme.categoryPalette[count % Theme.categoryPalette.count])
        try await store.editTree(.root(TaskPatch(categoryId: created.serverID)), in: task.id)
        #expect(store.task(task.id)?.category == name)
        let same = try await store.createCategory(name)
        #expect(same == created)
        let draft = TaskAddDraft(title: "資料を送る", category: same.name)
        try await store.addTask(draft.input(categoryID: same.serverID)).value
        await store.load()
        #expect(store.tasks.first { $0.title == draft.title }?.category == name)
        #expect(store.task(task.id)?.category == name)
        #expect(store.categories.filter { $0.name == name }.count == 1)
        #expect(await server.requests.filter { $0 == "POST /v1/categories" }.count == 1)
    }
}

@MainActor
extension TaskListingTests {
    func mounted<Content: View>(_ view: Content, height: CGFloat? = nil) throws -> (UIWindow, UIViewController) {
        let host = UIHostingController(rootView: view)
        host.safeAreaRegions = []
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        if let height {
            host.view.frame = CGRect(x: 0, y: 0, width: 375, height: height)
            window.addSubview(host.view)
        } else {
            window.rootViewController = host
        }
        window.isHidden = false
        host.view.layoutIfNeeded()
        return (window, host)
    }

    func accessibilityElements(in view: UIView) -> [NSObject] {
        (view.accessibilityElements as? [NSObject] ?? []).filter(\.isAccessibilityElement)
    }

    private func subview<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let match = view as? T { return match }
        return view.subviews.lazy.compactMap { self.subview(type, in: $0) }.first
    }

    private func waitUntil(_ description: Comment? = nil, _ condition: @escaping () -> Bool) async throws {
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
        let result = await XCTWaiter.fulfillment(of: [ready], timeout: 5)
        try #require(result == .completed, description)
    }

    @Test(arguments: [false, true], [false, true])
    func calendarChangesTheDayWithoutTogglingTheCard(open: Bool, timed: Bool) async throws {
        let store = try #require(SampleData.store())
        let calendar = Calendar.current
        let now = Date.now
        let earlier = try #require(calendar.date(byAdding: .month, value: -2, to: now))
        let previous = timed ? calendar.date(bySettingHour: 10, minute: 15, second: 0, of: earlier) : nil
        let input = NewTaskInput(title: "図を描く", dueAt: previous, plannedAt: now.addingTimeInterval(3600))
        try await store.addTask(input).value
        let item = try #require(store.tasks.first { $0.title == input.title })
        var toggled = false
        let card = TaskCard(task: item, isOpen: open, undo: nil, swipe: .constant(.closed), toggle: { toggled = true }, retain: {})
        let (window, host) = try mounted(card.environment(store).environment(\.accessibilityEnabled, true))
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let due = try #require(elements.first { $0.accessibilityLabel == "締切、\(item.due)" })
        #expect(due.accessibilityHint == "カレンダーで締切を変更")
        #expect(due.accessibilityTraits.contains(.button))
        #expect(due.accessibilityFrame.width >= 44 && due.accessibilityFrame.height >= 44)
        try #require(due.accessibilityActivate())

        try await waitUntil("カレンダーが開く") {
            guard let modal = host.presentedViewController else { return false }
            return modal.transitionCoordinator == nil && subview(UICalendarView.self, in: modal.view) != nil
        }
        let modal = try #require(host.presentedViewController)
        let view = try #require(subview(UICalendarView.self, in: modal.view))
        let selection = try #require(view.selectionBehavior as? UICalendarSelectionSingleDate)
        #expect((selection.selectedDate != nil) == timed)
        #expect(store.task(item.id)?.dueAt == previous)
        let today = calendar.dateComponents([.year, .month, .day], from: now)
        selection.delegate?.dateSelection(selection, didSelectDate: today)
        try await waitUntil("カレンダーが閉じて締切が保存される") {
            host.presentedViewController == nil && !store.editingTrees.contains(item.id) && store.task(item.id)?.dueAt != previous
        }
        let saved = try #require(store.task(item.id)?.dueAt)
        #expect(calendar.isDate(saved, inSameDayAs: now))
        #expect(ClockTime.minutes(saved) == (timed ? 10 * 60 + 15 : 23 * 60 + 59))
        #expect(store.task(item.id)?.plannedAt == item.plannedAt)
        #expect(!toggled)
    }

    @Test(arguments: [false, true])
    func tappingStartOpensCalendarAndWaitsForConfirmation(hasStart: Bool) async throws {
        let store = try #require(SampleData.store())
        let now = Date.now
        let initial = hasStart ? now.addingTimeInterval(3600) : nil
        try await store.addTask(NewTaskInput(title: "資料", plannedAt: initial)).value
        let item = try #require(store.tasks.first { $0.title == "資料" })
        var toggled = false
        let card = TaskCard(task: item, isOpen: false, undo: nil, swipe: .constant(.closed), toggle: { toggled = true }, retain: {})
        let (window, host) = try mounted(card.environment(store).environment(\.accessibilityEnabled, true))
        defer { window.isHidden = true }
        let label = item.start.map { "\($0)に始める" } ?? "始める時刻を設定"
        let start = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel == label })
        #expect(start.accessibilityTraits.contains(.button))
        #expect(start.accessibilityFrame.width >= 44 && start.accessibilityFrame.height >= 44)
        try #require(start.accessibilityActivate())
        try await waitUntil("始める時刻のカレンダーが開く") {
            guard let modal = host.presentedViewController else { return false }
            return modal.transitionCoordinator == nil && subview(UICalendarView.self, in: modal.view) != nil
        }
        let modal = try #require(host.presentedViewController)
        let view = try #require(subview(UICalendarView.self, in: modal.view))
        let selection = try #require(view.selectionBehavior as? UICalendarSelectionSingleDate)
        let day = Calendar.current.dateComponents([.year, .month, .day], from: now.addingTimeInterval(86400))
        selection.delegate?.dateSelection(selection, didSelectDate: day)
        #expect(store.task(item.id)?.plannedAt == item.plannedAt)
        #expect(!toggled)
    }

    @Test(arguments: [false, true])
    func openTitleEditsInlineAndRetryOnlyAppearsOnFailure(failed: Bool) throws {
        let store = try #require(SampleData.store())
        let item = TaskItem(id: UUID(), title: "資料の準備", isPlannedToday: false, category: "", statusIsDone: false,
                            decomposeFailed: failed)
        store.tasks = [item]
        var toggled = false
        let card = TaskCard(task: item, isOpen: true, undo: nil, swipe: .constant(.closed), toggle: { toggled = true }, retain: {})
        let (window, host) = try mounted(card.environment(store).environment(\.accessibilityEnabled, true), height: 440)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        #expect(elements.contains { $0.accessibilityLabel == "再試行" } == failed)
        #expect(elements.contains { $0.accessibilityLabel == "行動を追加" })
        #expect(elements.contains { $0.accessibilityLabel == "区分を追加" })
        let title = try #require(elements.first { $0.accessibilityLabel == item.title })
        #expect(title.accessibilityHint == "題名を編集")
        try #require(title.accessibilityActivate())
        host.view.layoutIfNeeded()
        let editing = accessibilityElements(in: host.view)
        #expect(editing.contains { $0.accessibilityLabel == "題名を保存" })
        let cancel = try #require(editing.first { $0.accessibilityLabel == "編集を取り消す" })
        try #require(cancel.accessibilityActivate())
        host.view.layoutIfNeeded()
        #expect(accessibilityElements(in: host.view).contains { $0.accessibilityLabel == item.title })
        #expect(!toggled)
    }

    @Test(arguments: [false, true])
    func confirmingInlineTitleSavesOrShowsTheOldTitleAndAnError(offline: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        try await store.addTask(NewTaskInput(title: "下書き")).value
        let item = try #require(store.tasks.first { $0.title == "下書き" })
        if offline { await server.disconnect() }
        let card = TaskCard(task: item, isOpen: true, undo: nil, swipe: .constant(.closed), toggle: {}, retain: {})
        let (window, host) = try mounted(card.environment(store).environment(\.accessibilityEnabled, true), height: 480)
        defer { window.isHidden = true }
        func element(_ label: String) -> NSObject? {
            host.view.layoutIfNeeded()
            return accessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        try #require(element(item.title)?.accessibilityActivate() == true)
        try await waitUntil("題名が入力欄に変わる") { subview(UITextField.self, in: host.view) != nil }
        let field = try #require(subview(UITextField.self, in: host.view))
        #expect(field.text == item.title)
        field.text = "  清書  "
        field.sendActions(for: .editingChanged)
        try #require(element("題名を保存")?.accessibilityActivate() == true)
        let message = "題名を保存できませんでした"
        try await waitUntil("題名の保存結果が反映される") {
            offline ? element(message) != nil : store.task(item.id)?.title == "清書"
        }
        #expect(store.task(item.id)?.title == (offline ? item.title : "清書"))
        #expect((element(message) != nil) == offline)
        if offline { #expect(element(item.title) != nil) }
        #expect(element("題名を保存") == nil)
    }

    @Test(arguments: [false, true])
    func addingACategoryFromTheCardSelectsItOnce(reuse: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let item = try #require(store.nextAction?.task)
        let existing = try #require(store.categories.first { $0.name != item.category })
        let name = reuse ? existing.name : "工作"
        let card = TaskCard(task: item, isOpen: true, undo: nil, swipe: .constant(.closed), toggle: {}, retain: {})
        let (window, host) = try mounted(card.environment(store).environment(\.accessibilityEnabled, true))
        defer { window.isHidden = true }
        let plus = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel == "区分を追加" })
        try #require(plus.accessibilityActivate())
        try await waitUntil("区分の名前を入力できる") {
            guard let modal = host.presentedViewController else { return false }
            return modal.transitionCoordinator == nil && subview(UITextField.self, in: modal.view) != nil
        }
        let modal = try #require(host.presentedViewController)
        let field = try #require(subview(UITextField.self, in: modal.view))
        field.text = " \(name) "
        field.sendActions(for: .editingChanged)
        field.sendActions(for: .editingDidEndOnExit)
        try await waitUntil("区分の選択がタスクに反映される") {
            host.presentedViewController == nil && store.task(item.id)?.category == name
        }
        #expect(store.categories.filter { $0.name == name }.count == 1)
        #expect(await server.requests.filter { $0 == "POST /v1/categories" }.count == (reuse ? 0 : 1))
    }

    @Test func deadlineAndStartFitAtTheLargestTextSize() throws {
        let store = try #require(SampleData.store())
        let day = Date.now.addingTimeInterval(21 * 86400)
        let item = TaskItem(id: UUID(), title: "資料", dueAt: day, plannedAt: day.addingTimeInterval(-3600),
                            isPlannedToday: false, category: String(repeating: "区分", count: 12), statusIsDone: false)
        let card = TaskCard(task: item, isOpen: false, undo: nil, swipe: .constant(.closed), toggle: {}, retain: {})
        let content = card.environment(store).dynamicTypeSize(.accessibility5).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(content, height: 750)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let due = try #require(elements.first { $0.accessibilityLabel == "締切、\(item.due)" }).accessibilityFrame
        let start = try #require(elements.first { $0.accessibilityLabel?.hasSuffix("に始める") == true }).accessibilityFrame
        let frame = host.view.convert(host.view.bounds, to: window)
        #expect(due.width >= 44 && due.height >= 44)
        #expect(frame.contains(due) && frame.contains(start))
        #expect(!due.intersects(start))
    }

    @Test func theCategoryFilterHasNoCreationButton() throws {
        let store = try #require(SampleData.store())
        let bar = TaskCategoryFilter(category: .constant(nil))
        let (window, host) = try mounted(bar.environment(store).environment(\.accessibilityEnabled, true), height: 90)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        #expect(elements.contains { $0.accessibilityLabel == "区分で絞る" })
        #expect(!elements.contains { $0.accessibilityLabel == "区分を追加" })
    }
}
