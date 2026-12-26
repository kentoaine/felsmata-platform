import Foundation
import SwiftUI
import Testing
import XCTest
@testable import FELSMATA

@MainActor
struct TaskQuestionTests {
    private func mapped(_ rows: [[String: Any]]?) throws -> TaskItem {
        var task: [String: Any] = [
            "id": UUID().uuidString, "title": "レポート", "goal": "", "status": "open", "source": "manual",
            "load": "normal", "created_at": "2026-12-01T00:00:00Z", "fm_task_nodes": [],
        ]
        task["fm_task_questions"] = rows
        let data = try JSONSerialization.data(withJSONObject: task)
        let response = try APIClient.decoder.decode(TaskDTO.self, from: data)
        return TaskMapping.item(response, categories: [], plannedToday: [])
    }

    @Test func legacyAndPartialResponsesKeepTheTaskVisible() throws {
        #expect(try mapped(nil).questions.isEmpty)
        #expect(try mapped([]).questions.isEmpty)
        let invalid = try mapped([
            [:], ["question": "表示形式は？", "options": ["図", "表"]],
            ["id": UUID().uuidString, "question": "形式は？", "options": ["表"]],
            ["id": UUID().uuidString, "question": "形式は？", "options": ["図", "表", "写真", "文", "画像"]],
            ["id": UUID().uuidString, "question": "形式は？", "options": [" ", "表"]],
        ])
        #expect(invalid.questions.isEmpty)
    }

    @Test func atMostTwoQuestionsInPositionOrderKeepTheOriginalChoiceIndices() throws {
        let first = UUID(), second = UUID()
        let item = try mapped([
            ["id": second.uuidString, "position": 1, "question": "形式は？", "options": ["表", "図"]],
            ["id": UUID().uuidString, "position": 2, "question": "資料は？", "options": ["手順書", "ノート"]],
            ["id": first.uuidString, "position": 0, "question": "範囲は？", "options": ["全体", "前半", "後半", "要点"]],
            ["id": first.uuidString, "position": 0, "question": "範囲は？", "options": ["前半", "後半"]],
        ])
        #expect(item.questions.map(\.id) == [first, second])
        #expect(item.questions.first?.options == ["全体", "前半", "後半", "要点"])
    }

    @Test(arguments: [TaskQuestion.Answer.option(0), .option(2), .dismiss])
    func theAnswerReplacesTheTreeAndDismissOnlyClosesOneQuestion(answer: TaskQuestion.Answer) async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        var api = sample.api
        api.transport = { request in
            if request.url?.path.hasSuffix("/answer") == true {
                let body = try #require(request.httpBody)
                switch answer {
                case .option(let index):
                    #expect(try JSONDecoder().decode([String: Int].self, from: body) == ["option": index])
                case .dismiss:
                    #expect(try JSONDecoder().decode([String: Bool].self, from: body) == ["dismiss": true])
                }
            }
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        let task = try #require(store.tasks.first { $0.questions.count == 2 })
        let question = try #require(task.questions.first)
        let edit = TaskTreeEdit.answer(question.id, answer)
        try await store.editTree(edit, in: task.id)
        let saved = try #require(store.task(task.id))
        #expect(saved.questions == Array(task.questions.dropFirst()))
        switch answer {
        case .option(let index):
            #expect(saved.actions.last?.title.contains(question.options[index]) == true)
        case .dismiss:
            #expect(saved.tree == task.tree)
        }
        let path = "/v1/tasks/\(task.id.uuidString)/questions/\(question.id.uuidString)/answer"
        let requests = await server.requests
        #expect(Array(requests.suffix(2)) == ["POST " + path.lowercased(), "POST /v1/plan/today"])
        #expect(store.editingTrees.isEmpty)
        await #expect(throws: APIClient.Failure.server(status: 409, code: "question_closed")) {
            try await store.editTree(edit, in: task.id)
        }
        #expect(await server.requests == requests)
    }

    @Test func aLostResponseReloadsTheSavedAnswerInsteadOfOfferingItAgain() async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        var api = sample.api
        api.transport = { request in
            let reply = try await server.respond(to: request)
            if request.url?.path.hasSuffix("/answer") == true { throw APIClient.Failure.offline }
            return reply
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        let task = try #require(store.tasks.first { !$0.questions.isEmpty })
        let question = try #require(task.questions.first)
        await #expect(throws: APIClient.Failure.offline) {
            try await store.editTree(.answer(question.id, .option(0)), in: task.id)
        }
        let reloaded = try #require(store.task(task.id))
        #expect(reloaded.questions == Array(task.questions.dropFirst()))
        #expect(reloaded.actions.last?.title.contains(question.options[0]) == true)
        #expect(store.editingTrees.isEmpty)
        #expect(await server.requests.filter { $0.hasSuffix("/answer") }.count == 1)
    }

    @Test func aSavedAnswerStaysClosedWhenRebuildingTheTreeFails() async throws {
        let sample = try #require(SampleData.store())
        let list: TasksResponse = try await sample.api.get("/v1/tasks")
        let row = try #require(list.tasks.first { $0.fmTaskQuestions?.count == 2 })
        let id = try #require(row.fmTaskQuestions?.first?.id)
        var saved = row
        saved.fmTaskQuestions?.removeFirst()
        saved.decomposeFailed = true
        let body = try APIClient.encoder.encode(saved)
        var api = sample.api
        let transport = api.transport
        api.transport = { request in
            guard let url = request.url, url.path.hasSuffix("/answer") else { return try await transport(request) }
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (body, response)
        }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        store.mergeTasks([row])
        let before = try #require(store.task(row.id))
        try await store.editTree(.answer(id, .option(0)), in: row.id)
        let after = try #require(store.task(row.id))
        #expect(after.decomposeFailed)
        #expect(after.questions == Array(before.questions.dropFirst()))
        #expect(after.tree == before.tree)
    }

    @Test func outOfRangeChoicesAndCompletedTasksCannotSubmit() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let task = try #require(store.tasks.first { !$0.questions.isEmpty })
        let question = try #require(task.questions.first)
        let requests = await server.requests
        for index in [-1, question.options.count] {
            await #expect(throws: APIClient.Failure.server(status: 422, code: "invalid_option")) {
                try await store.editTree(.answer(question.id, .option(index)), in: task.id)
            }
        }
        let edit = TaskTreeEdit.answer(question.id, .option(0))
        #expect(throws: APIClient.Failure.server(status: 409, code: "task_changed")) {
            try edit.validate(in: task.tree, isDone: true, questions: task.questions)
        }
        #expect(await server.requests == requests)
        #expect(store.editingTrees.isEmpty)
    }
}

private actor FailFirstAnswer {
    var failed = false

    func respond(to request: URLRequest, using server: SampleServer) async throws -> (Data, HTTPURLResponse) {
        if request.url?.path.hasSuffix("/answer") == true, !failed {
            failed = true
            throw APIClient.Failure.offline
        }
        return try await server.respond(to: request)
    }
}

@MainActor
extension TaskQuestionTests {
    @Test(arguments: [false, true])
    func onlyTheConfirmationQueueOffersTaskQuestions(expanded: Bool) async throws {
        let store = try #require(SampleData.store(server: SampleServer()))
        await store.load()
        let task = try #require(store.tasks.first { !$0.questions.isEmpty && !$0.isDone })
        let first = try #require(task.questions.first)
        let card = TaskCard(task: task, isOpen: expanded, undo: nil, swipe: .constant(.closed), toggle: {}, retain: {})
            .environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(card, height: 480)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        #expect(elements.contains { $0.accessibilityLabel == task.title })
        #expect(!elements.contains { $0.accessibilityHint?.contains(first.text) == true })
        #expect(!elements.contains { $0.accessibilityLabel == first.text })
        #expect(store.confirmations.taskPrompts.contains { $0.taskID == task.id && $0.question == first })
    }

    @Test(arguments: [false, true])
    func aFailedQuestionShowsAnErrorAndAcceptsAnotherTap(dismiss: Bool) async throws {
        let server = SampleServer()
        let sample = try #require(SampleData.store(server: server))
        let failure = FailFirstAnswer()
        var api = sample.api
        api.transport = { try await failure.respond(to: $0, using: server) }
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        let task = try #require(store.tasks.first { !$0.questions.isEmpty })
        let question = try #require(task.questions.first)
        let prompt = try #require(store.confirmations.taskPrompts.first { $0.id == question.id })
        let confirmation = TaskQuestionConfirmation(prompt: prompt)
            .environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(confirmation, height: 480)
        defer { window.isHidden = true }
        func element(_ label: String) -> NSObject? {
            host.view.layoutIfNeeded()
            return accessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        let label = dismiss ? "このまま進める" : question.options[0]
        try #require(element(label)?.accessibilityActivate() == true)
        let message = "送信を確認できません。もう一度押してください"
        let error = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in element(message) != nil }, object: nil)
        try #require(await XCTWaiter.fulfillment(of: [error], timeout: 5) == .completed)
        #expect(store.task(task.id)?.questions == task.questions)
        #expect(store.editingTrees.isEmpty)
        try #require(element(label)?.accessibilityActivate() == true)
        let sent = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            store.task(task.id)?.questions == Array(task.questions.dropFirst()) && store.editingTrees.isEmpty
        }, object: nil)
        try #require(await XCTWaiter.fulfillment(of: [sent], timeout: 5) == .completed)
        #expect(element(message) == nil)
        #expect(!store.confirmations.taskPrompts.contains { $0.id == question.id })
    }
}
