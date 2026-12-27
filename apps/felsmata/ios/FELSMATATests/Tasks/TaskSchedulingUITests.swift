import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct TaskSchedulingUITests {
    @Test(arguments: [false, true])
    func dateOnlyDeadlineLeavesStartAutomatic(hasDeadline: Bool) throws {
        let store = try #require(SampleData.store())
        let day = try #require(Calendar.current.date(byAdding: .day, value: 7, to: .now))
        let draft = TaskAddDraft(title: "表を作る", hasDue: hasDeadline, due: day)
        let input = draft.input(categoryID: nil)
        let task = TaskItem(id: UUID(), title: input.title, dueAt: input.dueAt, plannedAt: input.plannedAt,
                            isPlannedToday: false, category: "", statusIsDone: false)
        let card = TaskCard(task: task, isOpen: false, undo: nil, swipe: .constant(.closed), toggle: {}, retain: {})
        let (window, host) = try mounted(card.environment(store).environment(\.accessibilityEnabled, true), height: 240)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let deadline = try #require(elements.first { $0.accessibilityLabel == "締切、\(task.due)" })
        let start = try #require(elements.first { $0.accessibilityLabel == "始める時刻を設定" })
        #expect(start.accessibilityValue == "おまかせ")
        #expect(!deadline.accessibilityFrame.intersects(start.accessibilityFrame))
        #expect(task.due == (hasDeadline ? TaskMapping.dueText(day, now: .now) : "いつでも"))
    }

    @Test func aPastFixedStartIsDistinctFromAutomaticScheduling() {
        let now = Date.now
        let start = now.addingTimeInterval(3600)
        #expect(TaskStartStatus(start, now: now).text.hasSuffix("から"))
        #expect(TaskStartStatus(start, now: start).text == "開始予定を過ぎました")
        #expect(TaskStartStatus(nil, now: start).text == "おまかせ")
    }

    @Test(arguments: [0, 1, 2])
    func detailsShowTheFirstOpenActionAndRemainingCount(completed: Int) throws {
        let store = try #require(SampleData.store())
        let actions = ["要点を書く", "図を描く"].enumerated().map { index, title in
            TaskNode(id: UUID(), title: title, isAction: true, position: index, doneAt: index < completed ? .now : nil)
        }
        let task = TaskItem(id: UUID(), title: "資料を作る", isPlannedToday: false, category: "",
                            statusIsDone: false, tree: TaskTree(actions))
        let details = TaskDetails(task: task, beforeEditingActions: {})
        let (window, host) = try mounted(details.environment(store).environment(\.accessibilityEnabled, true), height: 480)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let states = actions.map { action in elements.first { $0.accessibilityLabel == action.title }?.accessibilityValue }
        switch completed {
        case 0: #expect(states == ["次の一歩、残り2個", "未完了"])
        case 1: #expect(states == ["完了", "次の一歩、残り1個"])
        default: #expect(states == ["完了", "完了"])
        }
    }

    @Test func detailsPreferThePlannedActionToAnEarlierOpenAction() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let next = try #require(store.nextAction)
        var task = next.task
        let earlier = TaskNode(id: UUID(), title: "図を確認する", isAction: true, position: 0)
        let goal = TaskNode(id: UUID(), title: "構成を考える", isAction: false, position: 1)
        var selected = next.action
        selected.parentId = goal.id
        selected.position = 0
        task.nodes = [earlier, goal, selected]
        let details = TaskDetails(task: task, beforeEditingActions: {})
        let (window, host) = try mounted(details.environment(store).environment(\.accessibilityEnabled, true), height: 750)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let planned = try #require(elements.first { $0.accessibilityLabel == next.action.title })
        let other = try #require(elements.first { $0.accessibilityLabel == earlier.title })
        #expect(planned.accessibilityValue?.hasPrefix("次の一歩") == true)
        #expect(other.accessibilityValue == "未完了")
    }
}
