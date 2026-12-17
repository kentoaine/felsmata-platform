import Foundation
import Testing
@testable import FELSMATA

struct TaskTreeTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func node(_ title: String, parent: UUID? = nil, goal: Bool = false, position: Int = 0, done: Bool = false) -> TaskNode {
        TaskNode(id: UUID(), parentId: parent, title: title, doneCriteria: goal ? "見出しがそろった。" : nil,
                 isAction: !goal, position: position, doneAt: done ? now : nil)
    }

    @Test func progressCountsOnlyDescendantActionsAndCollapsingDoesNotChangeIt() throws {
        let root = node("資料", goal: true)
        let child = node("章", parent: root.id, goal: true)
        let nested = node("節", parent: child.id, goal: true)
        let first = node("冒頭を書く", parent: nested.id, done: true)
        let second = node("続きを書く", parent: nested.id, position: 1)
        let third = node("共有する", parent: root.id, position: 1)
        let other = node("返信する", position: 1, done: true)
        let tree = TaskTree([other, third, nested, child, second, first, root])
        #expect(tree.progress == ActionProgress(done: 2, total: 4))
        #expect(tree.actions.map(\.id) == [first.id, second.id, third.id, other.id])
        #expect(tree.rows.first?.progress == ActionProgress(done: 1, total: 3))
        #expect(tree.rows[1].progress == ActionProgress(done: 1, total: 2))
        #expect(tree.rows[2].progress.label == "1/2")
        #expect(tree.rows[2].node.doneCriteria == "見出しがそろった。")
        #expect(tree.rows[3].depth == 4)
        #expect(tree.visibleRows(expanded: []).map(\.id) == [root.id, other.id])
        #expect(tree.visibleRows(expanded: [root.id, nested.id]).map(\.id) == [root.id, child.id, third.id, other.id])
        let expanded = tree.expandedGoals(for: second.id)
        #expect(expanded == [root.id, child.id, nested.id])
        #expect(tree.branch(through: nested.id) == expanded)
        #expect(tree.branch(through: first.id).isEmpty)
        #expect(tree.visibleRows(expanded: expanded) == tree.rows)
        #expect(tree.expandedGoals(for: UUID()).isEmpty)
        #expect(tree.progress.fraction == 0.5)
    }

    @Test func skipsEmptyBranchesAndHandlesCyclesOrArchivedParentsWithoutCountingThem() {
        let empty = node("省略", goal: true)
        let deeper = node("省略した子", parent: empty.id, goal: true)
        var archived = node("以前の見出し", goal: true)
        archived.archivedAt = now
        let hidden = node("古い行動", parent: archived.id)
        var a = node("枝A", goal: true)
        let b = node("枝B", parent: a.id, goal: true)
        a.parentId = b.id
        let orphan = node("別の木", parent: UUID())
        let tree = TaskTree([a, b, empty, deeper, archived, hidden, orphan])
        #expect(tree.rows.isEmpty)
        #expect(tree.unfinishedGoals.map(\.id) == [deeper.id])
        #expect(tree.actions.isEmpty)
        #expect(tree.progress == ActionProgress())
        #expect(tree.progress.fraction == 0)
    }

    @Test func onlyExplicitlySkippedUneditedPhasesAreHiddenFromTheEmptyGoalsMenu() {
        var skipped = node("確認", goal: true)
        skipped.origin = "ai"
        var kept = node("構成", goal: true, position: 1)
        kept.origin = "ai"
        var edited = node("本文", goal: true, position: 2)
        edited.origin = "user"
        let action = node("共有する", position: 3)
        let dto = TaskDTO(id: UUID(), title: "資料", goal: "", load: "normal", status: "open",
                          source: "manual", createdAt: now, fmTaskNodes: [skipped, kept, edited, action],
                          fmTaskPhases: [.init(id: skipped.id, skipped: true), .init(id: kept.id, skipped: false),
                                         .init(id: edited.id, skipped: true)])
        var item = TaskMapping.item(dto, categories: [], plannedToday: [])
        #expect(item.tree.unfinishedGoals.map(\.id) == [kept.id, edited.id])
        item.setAction(action.id, done: true)
        #expect(item.tree.unfinishedGoals.map(\.id) == [kept.id, edited.id])
        #expect(item.tree.progress == ActionProgress(done: 1, total: 1))
    }

    @Test func reorderUsesServerSiblingIndicesIncludingSkippedGoalsAndBreaksTiesByID() throws {
        let a = node("先", position: 0)
        let skipped = node("省略", goal: true, position: 1)
        let b = node("後", position: 8)
        let c = node("同順位", position: 8)
        let tree = TaskTree([c, skipped, b, a])
        let first = try #require(tree.actions.dropFirst().first)
        let last = try #require(tree.actions.last)
        #expect(first.id.uuidString < last.id.uuidString)
        #expect(tree.destination(for: a, offset: -1) == nil)
        #expect(tree.destination(for: a, offset: 1) == 2)
        #expect(tree.destination(for: first, offset: -1) == 0)
        #expect(tree.destination(for: last, offset: 1) == nil)
        #expect(tree.destination(for: skipped, offset: 1) == nil)
    }

    @Test func nextActionMustBeTheExactPendingNodeOfTheSpecifiedTask() {
        let a = node("読む")
        let b = node("書く", position: 1)
        var item = TaskItem(id: UUID(), title: "資料", isPlannedToday: true, category: "", statusIsDone: false, tree: TaskTree([a, b]))
        var next = PlannedAction(taskId: item.id, nodeId: b.id, title: b.title, start: 10_000)
        #expect(next.resolve(in: [item])?.action.id == b.id)
        next.taskId = UUID()
        #expect(next.resolve(in: [item]) == nil)
        next.taskId = item.id
        next.nodeId = UUID()
        #expect(next.resolve(in: [item]) == nil)
        next.nodeId = b.id
        item.setAction(b.id, done: true)
        #expect(next.resolve(in: [item]) == nil)
        #expect(item.pendingAction(a.id) == a)
    }

    @Test func oldResponsesDisplayNoInventedTreeOrCount() throws {
        let row = #"""
        {"id":"00000000-0000-4000-8000-000000000001","title":"資料","goal":"","load":"normal","status":"open",
         "source":"manual","created_at":"2026-12-11T00:00:00Z","fm_task_steps":[{"minutes":25}],"fm_task_phases":[{}]}
        """#
        let dto = try APIClient.decoder.decode(TaskDTO.self, from: Data(row.utf8))
        let item = TaskMapping.item(dto, categories: [], plannedToday: [])
        #expect(item.actions.isEmpty && !item.isDone)
        let json = #"""
        {"date":"2026-12-11","level":"steady","blocks":[],"events":[],"sleepDebtMinutes":10,
         "windDownAt":"2026-12-11T14:00:00Z","bedtimeAt":"2026-12-11T15:00:00Z",
         "spread":[{"taskId":"00000000-0000-4000-8000-000000000001","remainingMinutes":50,"todayMinutes":25,
          "unplacedMinutes":0,"days":[{"date":"2026-12-11","minutes":25}],"horizonComplete":true}]}
        """#
        let plan = try APIClient.decoder.decode(DayPlanDTO.self, from: Data(json.utf8))
        #expect(plan.nextAction == nil)
        #expect(plan.remainingToday(in: [item]) == nil)
        #expect(plan.spread?.first?.remainingActions == nil)
        #expect(plan.spread?.first?.days.first?.actionCount == nil)
    }

    @Test func countFieldsWinOverLegacyMinutesAndTheSelectedBlockIsNotInferredFromOrder() throws {
        let json = #"""
        {"date":"2026-12-11","level":"steady","events":[],"sleepDebtMinutes":10,
         "windDownAt":"2026-12-11T14:00:00Z","bedtimeAt":"2026-12-11T15:00:00Z","actionCount":2,
         "blocks":[
          {"kind":"focus","start":1796947200000,"end":1796948700000,"taskId":"00000000-0000-4000-8000-000000000001",
           "stepId":"00000000-0000-4000-8000-000000000002","title":"読む"},
          {"kind":"focus","start":1796949000000,"end":1796950500000,"taskId":"00000000-0000-4000-8000-000000000001",
           "stepId":"00000000-0000-4000-8000-000000000003","title":"書く"}],
         "nextAction":{"taskId":"00000000-0000-4000-8000-000000000001","nodeId":"00000000-0000-4000-8000-000000000003",
                       "title":"書く","start":1796949000000},
         "spread":[{"taskId":"00000000-0000-4000-8000-000000000001","remainingMinutes":25,"remainingActions":7,"todayActions":2,
          "unplacedActions":3,"days":[{"date":"2026-12-11","actionCount":2,"minutes":25}],"horizonComplete":false}]}
        """#
        let plan = try APIClient.decoder.decode(DayPlanDTO.self, from: Data(json.utf8))
        let next = try #require(plan.nextAction)
        #expect(plan.blocks.map(next.matches) == [false, true])
        let nodes = try plan.blocks.enumerated().map { index, block in
            TaskNode(id: try #require(block.stepId), title: block.title, isAction: true, position: index)
        }
        var task = TaskItem(id: next.taskId, title: "資料", isPlannedToday: true, category: "", statusIsDone: false, tree: TaskTree(nodes))
        #expect(plan.remainingToday(in: [task]) == 2)
        task.setAction(next.nodeId, done: true)
        #expect(plan.remainingToday(in: [task]) == 1)
        #expect(plan.nextAction?.resolve(in: [task]) == nil)
        let spread = try #require(plan.spread?.first)
        #expect(SpreadStrip.summary(spread) == "残り7個、今日2個、2026-12-11は2個、未配置 3個")
        #expect(SpreadStrip.unplaced(2, complete: true) == "入りきらない行動 2個")
    }

    @Test func newGoalWithFirstActionRespectsTreeLimits() {
        let empty = TaskTree([])
        #expect(empty.allowsAddition(atParentDepth: 2, isAction: false))
        #expect(!empty.allowsAddition(atParentDepth: 3, isAction: false))
        #expect(empty.allowsAddition(atParentDepth: 3, isAction: true))
        #expect(!empty.allowsAddition(atParentDepth: 4, isAction: true))
        let nearlyFull = TaskTree((0..<59).map { node("工程\($0)", goal: true, position: $0) })
        #expect(!nearlyFull.allowsAddition(atParentDepth: 0, isAction: false))
        #expect(nearlyFull.allowsAddition(atParentDepth: 0, isAction: true))
        let full = TaskTree((0..<40).map { node("行動\($0)", position: $0) })
        #expect(!full.allowsAddition(atParentDepth: 0, isAction: false))
        #expect(!full.allowsAddition(atParentDepth: 0, isAction: true))
    }

    @Test func emptyGoalsRetainTheirDepthEvenWhenTheirBranchHasNoVisibleRows() throws {
        let first = node("資料", goal: true)
        let second = node("章", parent: first.id, goal: true)
        let third = node("節", parent: second.id, goal: true)
        let fourth = node("項", parent: third.id, goal: true)
        for branch in [[first, second, third], [first, second, third, fourth]] {
            let tree = TaskTree(branch)
            #expect(tree.rows.isEmpty)
            let empty = try #require(tree.unfinishedGoals.first)
            let depth = try #require(tree.depth(of: empty.id))
            #expect(depth == branch.count)
            #expect(tree.allowsAddition(atParentDepth: depth, isAction: true) == (branch.count == 3))
        }
    }

    @Test func removingAnActionMustLeaveAnotherPendingActionAnywhereInTheTree() {
        let goal = node("図版", goal: true)
        let last = node("軸を入れる", parent: goal.id)
        let done = node("図を選ぶ", done: true)
        var archived = node("下書きを送る")
        archived.archivedAt = now
        let tree = TaskTree([goal, last, done, archived])
        #expect(!TaskTree([goal, last]).hasPendingAction(excluding: last.id))
        #expect(!tree.hasPendingAction(excluding: last.id))
        #expect(tree.hasPendingAction(excluding: done.id))
        let other = node("資料を共有する")
        #expect(!TaskTree([other]).hasPendingAction(excluding: other.id))
        #expect(TaskTree(tree.nodes + [other]).hasPendingAction(excluding: last.id))
    }

    @Test func manualGoalsAllowSeveralSentencesAndLineBreaksWithinTheUtf16Limits() {
        let text = "下書きを共有した。\nコメントを確認した。"
        var draft = TaskNodeDraft.editing(node("資料（1/4）", goal: true))
        draft.criteria = "  \(text)  "
        guard case .edit(_, let patch) = draft.edit else { Issue.record("子ゴールを編集できない"); return }
        #expect(patch == TaskNodePatch(title: "資料（1/4）", doneCriteria: text))
        draft.criteria = "  \n "
        #expect(draft.edit == nil)
        draft.criteria = String(repeating: "𠮷", count: 200)
        #expect(draft.edit != nil)
        draft.criteria += "字"
        #expect(draft.edit == nil)

        var root = TaskNodeDraft(mode: .root, isAction: false, title: "発表資料", criteria: text)
        #expect(root.edit != nil)
        root.criteria = String(repeating: "字", count: 201)
        #expect(root.edit == nil)
        root.criteria = " \n "
        guard case .root(_, let criteria) = root.edit else { Issue.record("タスクの完了基準を消せない"); return }
        #expect(criteria.isEmpty)
    }

    @Test func goalDraftRequiresCriteriaAndAFirstActionButAnActionNeverSendsCriteria() throws {
        let parent = UUID()
        var goal = TaskNodeDraft.new(parent: parent, isAction: false)
        goal.title = "  構成  "
        #expect(goal.edit == nil)
        goal.criteria = "順番が決まった。"
        #expect(goal.edit == nil)
        goal.firstAction = "見出しを書く"
        guard case .add(let input) = goal.edit else { Issue.record("ゴールを追加できない"); return }
        #expect(input == NewTaskNode(parentId: parent, title: "構成", isAction: false, doneCriteria: goal.criteria))
        let action = node("読む")
        var draft = TaskNodeDraft.editing(action)
        draft.criteria = "行動には付けない"
        guard case .edit(let id, let patch) = draft.edit else { Issue.record("行動を編集できない"); return }
        #expect(id == action.id)
        #expect(patch == TaskNodePatch(title: action.title))
    }
}
