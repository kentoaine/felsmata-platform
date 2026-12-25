import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct BriefConfirmationTests {
    private func read(_ brief: [String: Any]?, status: String? = nil) throws -> TaskItem {
        var node: [String: Any] = ["id": UUID().uuidString, "title": "構成を作る", "is_action": true, "position": 0]
        node["prep_status"] = status
        var task: [String: Any] = [
            "id": UUID().uuidString, "title": "発表資料", "goal": "", "status": "open", "source": "manual",
            "load": "normal", "created_at": "2026-12-01T00:00:00Z", "fm_task_nodes": [node],
        ]
        task["brief"] = brief
        let row = try APIClient.decoder.decode(TaskDTO.self, from: JSONSerialization.data(withJSONObject: task))
        return TaskMapping.item(row, categories: [], plannedToday: [])
    }

    @Test func olderAndIncompleteTasksDoNotCreateConfirmations() throws {
        let store = try #require(SampleData.store())
        store.tasks = try [read(nil), read([:]), read(["assumptions": [" "]]),
                           read(["assumptions": ["1", "2", "3", "4"]]), read(["assumptions": [12]])]
        #expect(store.confirmations.count == 0)
        let brief = ["statement": "結果をまとめる", "deliverable": "発表資料", "assumptions": ["スライドは5枚", "図を入れる"]] as [String: Any]
        var task = try read(brief)
        store.tasks.append(task)
        #expect(store.confirmations.count == 1)
        let prompt = try #require(store.confirmations.briefs.first)
        #expect(prompt.brief == TaskBrief(statement: "結果をまとめる", deliverable: "発表資料", assumptions: ["スライドは5枚", "図を入れる"]))
        store.acceptBrief(prompt)
        #expect(store.confirmations.count == 0)
        task.brief?.assumptions = ["表を入れる"]
        store.tasks = [task]
        store.acceptBrief(prompt)
        #expect(store.confirmations.count == 1)
        task.statusIsDone = true
        store.tasks = [task]
        #expect(store.confirmations.count == 0)
    }

    @Test func acceptanceSurvivesRelaunchOnlyForThatOwnerAndDoesNotStoreTheWords() throws {
        let name = "brief.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let owner = UUID()
        let prompt = try #require(ConfirmationQueue.BriefPrompt(read(["assumptions": ["fictitious assumption"]])))
        let replies = DayReplies(owner: owner, defaults: defaults)
        replies.accept(prompt, openTasks: [prompt.taskID])
        replies.enter(.now.addingTimeInterval(86_400))
        #expect(DayReplies(owner: owner, defaults: defaults).confirmedBriefs[prompt.taskID] == prompt.id)
        #expect(DayReplies(owner: UUID(), defaults: defaults).confirmedBriefs.isEmpty)
        let saved = try #require(defaults.data(forKey: "day.replies.\(owner.uuidString)"))
        #expect(!String(decoding: saved, as: UTF8.self).contains("fictitious assumption"))
        replies.clear()
        #expect(DayReplies(owner: owner, defaults: defaults).confirmedBriefs.isEmpty)
    }

    @Test func correctionChangesActionAndReplansOnlyAfterAValidEdit() async throws {
        let server = SampleServer(now: SampleScene.firstPlan.now(), scene: .firstPlan)
        let store = try #require(SampleData.store(server: server, scene: .firstPlan))
        await store.load()
        let item = try #require(store.confirmations.briefs.first)
        let before = await server.requests
        let index = try #require(store.tasks.firstIndex { $0.id == item.taskID })
        store.tasks[index].title = "別の目的"
        await #expect(throws: APIClient.Failure.self) { try await store.reviseBrief(item, assumptions: ["図を入れる"]) }
        store.tasks[index].title = item.title
        for invalid in [[], item.brief.assumptions, ["  "], [String(repeating: "あ", count: 201)]] {
            await #expect(throws: APIClient.Failure.self) { try await store.reviseBrief(item, assumptions: invalid) }
        }
        #expect(await server.requests == before)
        let values = ["ポスター1枚にまとめる"]
        try await store.reviseBrief(item, assumptions: values)
        #expect(store.task(item.taskID)?.brief?.assumptions == values)
        #expect(store.confirmations.briefs.isEmpty)
        let blocks = store.currentPlan(at: store.sources.now())?.blocks ?? []
        #expect(blocks.contains { $0.taskId == item.taskID && $0.title.contains(values[0]) })
        #expect(await server.requests.filter { $0.hasSuffix("/decompose") }.count == 1)
        await #expect(throws: APIClient.Failure.self) { try await store.reviseBrief(item, assumptions: ["古い前提"]) }
        #expect(await server.requests.filter { $0.hasSuffix("/decompose") }.count == 1)
    }

    @Test func prepStatusIsPerActionAndOnlyKnownValuesAddALabel() throws {
        for (status, text) in [("requested", "下準備・依頼中"), ("received", "下準備・AIに届いた"), ("returned", "下準備・結果が戻った")] {
            #expect(try read(nil, status: status).actions.first?.preparationStatus == text)
        }
        #expect(try read(nil, status: "other").actions.first?.preparationStatus == nil)
        #expect(try read(nil).actions.first?.preparationStatus == nil)
    }

    @Test func finishedActionsKeepOnlyReturnedPreparations() throws {
        for status in [nil, "requested", "received", "returned"] {
            var node = try #require(read(nil, status: status).actions.first)
            node.prepRequested = true
            #expect(node.showsPreparation(taskDone: true, hasGeneral: false) == (status == "returned"))
            node.doneAt = .now
            #expect(node.showsPreparation(taskDone: false, hasGeneral: false) == (status == "returned"))
            #expect(node.preparationStatus == (status == "returned" ? "下準備・結果が戻った" : nil))
        }
    }
}
