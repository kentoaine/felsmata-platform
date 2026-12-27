import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct PlanAlternativeTests {
    @Test func onlyTheFirstThreeUsableChoicesForThisTaskSurviveMixedJSON() throws {
        let task = try TaskDayPlanTests.sample().task
        let id = task.id.uuidString
        let data = Data("""
        {"alternatives":[
          {"taskId":"\(UUID())","kind":"prep","resolves":true,"shortageAfter":0},
          {"taskId":"\(id)","kind":"new","resolves":true,"shortageAfter":0},
          {"taskId":"\(id)","kind":"deadline","resolves":true,"shortageAfter":0},
          {"taskId":"\(id)","kind":"earlier","resolves":true,"shortageAfter":0,"minutesToday":40,"more":true},
          {"taskId":"\(id)","kind":"place","resolves":false,"shortageAfter":9.5,"minutesToday":30,"toPlace":"図書館"},
          {"taskId":"\(id)","kind":"deadline","resolves":true,"shortageAfter":0,"extendDays":1},
          {"taskId":"\(id)","kind":"team","resolves":true,"shortageAfter":0}
        ]}
        """.utf8)
        let decision = try APIClient.decoder.decode(DayDecision.self, from: data)
        let choices = decision.choices(for: task)
        #expect(choices.map(\.kind) == [.earlier, .place, .deadline])
        #expect(choices.compactMap { $0.title(for: task) } == ["今日あと40分", "図書館で30分", "締切を1日のばす相談"])
        #expect(choices.map(\.outcome) == ["間に合う・不足0分", "あと10分不足", "間に合う・不足0分"])
        #expect(choices.last?.consultation(title: task.title)?.contains("1日") == true)
        #expect(decision.alternatives.last?.consultation(title: task.title)?.contains("分担") == true)
    }

    @Test func olderAndUnknownAlternativesKeepTheOriginalRemedies() throws {
        let task = try TaskDayPlanTests.sample().task
        for suffix in ["", #","alternatives":null"#, #","alternatives":[null,{"kind":"other"}]"#, #","alternatives":{}"#] {
            let json = """
            {"outlooks":[{"taskId":"\(task.id)","dueAt":5000,"outlook":"short","shortageMinutes":10,"remedies":["move","ask"]}]\(suffix)}
            """
            let decision = try APIClient.decoder.decode(DayDecision.self, from: Data(json.utf8))
            #expect(decision.choices(for: task).isEmpty)
            #expect(decision.outlooks.first?.remedies == [.move, .ask])
        }
    }

    @Test func scopeRequiresCurrentSkippableActionsAndLeavesWorkToDo() throws {
        var task = try TaskDayPlanTests.sample().task
        let first = TaskNode(id: UUID(), title: "推敲", isAction: true, position: 0, skippable: true)
        let second = TaskNode(id: UUID(), title: "提出", isAction: true, position: 1)
        task.nodes = [first, second]
        var choice = DayDecision.Alternative(taskId: task.id, kind: .scope, resolves: true, shortageAfter: 0, dropIds: [first.id])
        #expect(choice.title(for: task) == "「推敲」を外す")
        #expect(choice.removable(in: task) == [first])
        for ids in [[first.id, first.id], [UUID()], [second.id], [first.id, second.id]] {
            choice.dropIds = ids
            #expect(choice.removable(in: task) == nil)
        }
        choice.dropIds = [first.id]
        task.setAction(second.id, done: true)
        #expect(choice.removable(in: task) == nil)
    }

    @Test func selectionStartsTheShownMinutesAndAnOldOfferDoesNothing() async throws {
        for kind in [DayDecision.Alternative.Kind.earlier, .place] {
            let store = try #require(SampleData.store(scene: .firstPlan))
            await store.load()
            let shortage = try #require(store.shortage)
            let task = try #require(store.task(shortage.taskId))
            let offers = try #require(store.plan?.decision?.choices(for: task))
            #expect(offers.map(\.kind) == [.earlier, .place, .move])
            let choice = try #require(offers.first { $0.kind == kind })
            store.plan?.decision?.alternatives = []
            store.startAlternative(choice)
            #expect(store.focus == nil)
            store.plan?.decision?.alternatives = offers
            store.startAlternative(choice)
            #expect(store.focus?.taskID == task.id)
            #expect(store.focusTracker.session?.minutes == choice.minutesToday)
            #expect(store.task(task.id)?.doneCount == task.doneCount)
        }
    }

    @Test func moveDefersOnlyOneLaterActionAndReplansWithoutChangingTheDeadline() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan))
        await store.load()
        let shortage = try #require(store.shortage)
        let choice = try #require(store.plan?.decision?.alternatives.first { $0.kind == .move })
        let other = try #require(store.tasks.first { $0.title == "実験レポート" })
        let deadline = other.dueAt
        await store.moveAlternative(choice)
        let excluded = store.replies.declinedActions(at: store.sources.now())
        #expect(excluded.count == 1)
        #expect(excluded.allSatisfy { other.pendingAction($0.actionId) != nil })
        #expect(store.task(other.id)?.dueAt == deadline)
        #expect(store.shortage(for: shortage.taskId) == nil)
    }
}
