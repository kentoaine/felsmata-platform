import Foundation
import Testing
@testable import FELSMATA

private actor AddServer {
    private(set) var requests: [(method: String, path: String, body: Data)] = []
    private let taskID: UUID
    private let kindsStatus: Int
    private let decomposeStatus: Int
    private let initialFailure: Bool

    init(taskID: UUID, kindsStatus: Int = 200, decomposeStatus: Int = 200, initialFailure: Bool = false) {
        self.taskID = taskID
        self.kindsStatus = kindsStatus
        self.decomposeStatus = decomposeStatus
        self.initialFailure = initialFailure
    }

    private func row(title: String, decomposeFailed: Bool = false) -> String {
        let id = taskID.uuidString
        return #"""
        {"id":"\#(id)","title":"\#(title)","goal":"発表できる。","load":"normal","status":"open",
         "source":"manual","created_at":"2026-12-11T00:00:00Z","kind":"slides","quantity":20,"decompose_failed":\#(decomposeFailed),"fm_task_nodes":[
            {"id":"00000000-0000-0000-0000-000000000001","title":"構成を決める","is_action":false,"position":0,"done_criteria":"順番が決まった。"},
            {"id":"00000000-0000-0000-0000-000000000002","title":"見出しを書く","is_action":true,"position":0,
             "parent_id":"00000000-0000-0000-0000-000000000001"}]}
        """#
    }

    func respond(to request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        let method = request.httpMethod ?? ""
        requests.append((method, path, request.httpBody ?? Data()))
        var reply = (status: 200, body: "{}")
        if path.hasSuffix("/task-kinds") {
            reply = (kindsStatus, #"{"kinds":[{"kind":"slides","label":"スライド","unit":"枚","default_quantity":20,"max_quantity":200,"phases":[{"key":"outline","name":"構成を決める","todo":"","skippable":false}],"sources":[]}]}"#)
        } else if path.hasSuffix("/decompose") {
            reply = (decomposeStatus, decomposeStatus == 200 ? row(title: "具体化した題名") : "{}")
        } else if path.hasSuffix("/tasks"), method == "POST" {
            reply = (201, row(title: "ゼミ発表", decomposeFailed: initialFailure))
        } else if path.hasSuffix("/plan/today") {
            reply = (500, "{}")
        }
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil, headerFields: nil) else {
            throw APIClient.Failure.offline
        }
        return (Data(reply.body.utf8), response)
    }
}

private let slides = TaskKindDTO(kind: "slides", label: "スライド", unit: "枚", defaultQuantity: 20, maxQuantity: 200, phases: [])

private func json(_ input: NewTaskInput) throws -> [String: Any] {
    try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
}

struct TaskAddDraftTests {
    @Test func optionalStartUsesTheNextQuarterAndKeepsTheDeadlineIndependent() throws {
        let now = try #require(Timestamp.parse("2026-12-31T23:58:40+09:00"))
        let calendar = Timestamp.planCalendar
        let date = TaskStartTime.proposed(nil, now: now, calendar: calendar)
        #expect(date == Timestamp.parse("2027-01-01T00:00:00+09:00"))
        #expect(TaskStartTime.proposed(now.addingTimeInterval(-1), now: now, calendar: calendar) == date)
        let chosen = date.addingTimeInterval(420)
        #expect(TaskStartTime.proposed(chosen, now: now, calendar: calendar) == chosen)
        var draft = TaskAddDraft(title: "資料", plannedAt: chosen)
        #expect(draft.canSave(spec: nil, now: now))
        #expect(!draft.canSave(spec: nil, now: chosen))
        let startOnly = try json(draft.input(categoryID: nil, calendar: calendar))
        #expect(startOnly["plannedAt"] as? String == Timestamp.format(chosen))
        #expect(startOnly["dueAt"] == nil)
        draft.hasDue = true
        draft.due = chosen
        let both = draft.input(categoryID: nil, calendar: calendar)
        #expect(both.plannedAt == chosen)
        #expect(both.dueAt == Timestamp.parse("2027-01-01T23:59:00+09:00"))
        draft.plannedAt = nil
        let cleared = draft.input(categoryID: nil, calendar: calendar)
        #expect(try json(cleared)["plannedAt"] == nil)
        #expect(cleared.dueAt == both.dueAt)
    }

    @Test func quantityKeepsOnlyAsciiDigits() {
        #expect(TaskAddDraft.asciiDigits("２０") == "20")
        #expect(TaskAddDraft.asciiDigits("五½ 3a") == "3")
        #expect(TaskAddDraft.asciiDigits("") == "")
    }

    @Test func plainDraftSendsNoKindOrQuantity() throws {
        var draft = TaskAddDraft()
        draft.title = "  メール返信 "
        let body = try json(draft.input(categoryID: nil))

        #expect(body["title"] as? String == "メール返信")
        #expect(body["goal"] == nil)
        #expect(body["kind"] == nil)
        #expect(body["quantity"] == nil)
        #expect(body["dueAt"] == nil)
    }

    @Test func autoSendsKindOnlyAndFixedSendsQuantity() throws {
        var draft = TaskAddDraft()
        draft.title = "発表"
        draft.kind = .auto
        draft.quantityText = "20"
        let auto = try json(draft.input(categoryID: nil))
        #expect(auto["kind"] as? String == "auto")
        #expect(auto["quantity"] == nil)

        draft.kind = .fixed("slides")
        let fixed = try json(draft.input(categoryID: nil))
        #expect(fixed["kind"] as? String == "slides")
        #expect(fixed["quantity"] as? Int == 20)

        draft.quantityText = ""
        #expect(try json(draft.input(categoryID: nil))["quantity"] == nil)
    }

    @Test(arguments: [("20", true), ("", true), ("200", true), ("201", false), ("0", false), ("-3", false), ("1e3", false)])
    func quantityMustStayInTheKindsRange(text: String, valid: Bool) {
        var draft = TaskAddDraft()
        draft.title = "発表"
        draft.kind = .fixed("slides")
        draft.quantityText = text

        #expect(draft.canSave(spec: slides) == valid)
    }

    @Test func titleIsRequired() {
        var draft = TaskAddDraft()
        draft.title = "   "
        #expect(!draft.canSave(spec: nil))
    }

    @Test func titleMustFitTheServerLimitInUtf16() {
        var draft = TaskAddDraft()
        draft.title = String(repeating: "あ", count: 120)
        #expect(draft.canSave(spec: nil))
        draft.title = String(repeating: "あ", count: 121)
        #expect(!draft.canSave(spec: nil))
        draft.title = String(repeating: "👍", count: 61)
        #expect(!draft.canSave(spec: nil))
        draft.title = String(repeating: "👍", count: 60)
        #expect(draft.canSave(spec: nil))
    }

    @Test func deadlineIsTheEndOfTheChosenDay() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        var draft = TaskAddDraft()
        draft.hasDue = true
        draft.due = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 18, hour: 9)))

        let due = try #require(draft.dueAt(calendar: calendar))
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: due)
        #expect([parts.month, parts.day, parts.hour, parts.minute] == [12, 18, 23, 59])

        draft.hasDue = false
        #expect(draft.dueAt(calendar: calendar) == nil)
    }

    @Test func fixedKindSendsCategoryAndTitleWithoutCriteriaOrAnEstimate() throws {
        let category = UUID()
        var draft = TaskAddDraft(title: " 資料 ", kind: .fixed("slides"))
        #expect(draft.canSave(spec: slides))
        let body = try json(draft.input(categoryID: category))
        #expect(body["title"] as? String == "資料")
        #expect(body["categoryId"] as? String == category.uuidString)
        #expect(body["goal"] == nil)
        #expect(body["minutes"] == nil && body["quantity"] == nil)
        var meeting = slides
        meeting.unit = "分"
        #expect(!meeting.allowsQuantity)
        #expect(draft.canSave(spec: meeting))
        draft.quantityText = "20"
        #expect(!draft.canSave(spec: meeting))
    }
}

@MainActor
struct TaskAddStoreTests {
    private func store(_ server: AddServer) throws -> Store {
        let url = try #require(URL(string: "https://sample.invalid"))
        let api = APIClient(baseURL: url, accessToken: { "sample" }, transport: { try await server.respond(to: $0) })
        return Store(api: api, database: try LocalDatabase(path: nil),
                     sources: DeviceSources(healthMetrics: { _ in [] }, events: { _, _ in [] }, currentPlace: { nil }))
    }

    @Test(arguments: [TaskAddDraft.Kind.none, .auto, .fixed("slides")])
    func creationUsesTheReturnedTreeOnly(kind: TaskAddDraft.Kind) async throws {
        let server = AddServer(taskID: UUID())
        let store = try store(server)
        let draft = TaskAddDraft(title: "ゼミ発表", kind: kind, quantityText: "20")
        let background = try await store.addTask(draft.input(categoryID: nil))
        #expect(store.tasks.map(\.title) == ["ゼミ発表"])
        #expect(store.tasks.first?.actions.map(\.title) == ["見出しを書く"])
        #expect(store.tasks.first?.progress == ActionProgress(done: 0, total: 1))
        await background.value
        let paths = await server.requests.map(\.path)
        #expect(paths == ["/v1/tasks", "/v1/plan/today"])
    }

    @Test func retrySendsForceOnceAndClearsTheFailure() async throws {
        let id = UUID()
        let server = AddServer(taskID: id, initialFailure: true)
        let store = try store(server)
        let refresh = try await store.addTask(NewTaskInput(title: "ゼミ発表"))
        await refresh.value
        #expect(store.task(id)?.decomposeFailed == true)
        try await store.editTree(.decompose, in: id)
        #expect(store.task(id)?.decomposeFailed == false)
        await #expect(throws: APIClient.Failure.server(status: 409, code: "task_changed")) {
            try await store.editTree(.decompose, in: id)
        }
        let requests = await server.requests.filter { $0.path.hasSuffix("/decompose") }
        #expect(requests.count == 1)
        let request = try #require(requests.first)
        #expect(request.path == "/v1/tasks/\(id.uuidString.lowercased())/decompose")
        #expect(try JSONDecoder().decode([String: Bool].self, from: request.body) == ["force": true])
        #expect(store.tasks.map(\.title) == ["具体化した題名"])
        #expect(store.editingTrees.isEmpty)
    }

    @Test func failedRetryLeavesTheCurrentTreeEditable() async throws {
        let id = UUID()
        let server = AddServer(taskID: id, decomposeStatus: 502, initialFailure: true)
        let store = try store(server)
        let refresh = try await store.addTask(NewTaskInput(title: "ゼミ発表"))
        await refresh.value
        let before = store.tasks
        await #expect(throws: APIClient.Failure.self) { try await store.editTree(.decompose, in: id) }
        #expect(store.tasks == before)
        #expect(store.editingTrees.isEmpty)
        store.editingTrees.insert(id)
        let action = try #require(store.tasks.first?.actions.first)
        #expect(store.toggle(action: action.id, in: id) == nil)
        await #expect(throws: APIClient.Failure.self) { try await store.editTree(.delete(action.id), in: id) }
        #expect(store.tasks == before)
    }

    @Test func unreadableKindTableFallsBackToNil() async throws {
        let store = try store(AddServer(taskID: UUID(), kindsStatus: 404))
        #expect(await store.taskKinds() == nil)
    }

    @Test func kindTableRetainsPhaseNamesForOmissionSettings() async throws {
        let store = try store(AddServer(taskID: UUID()))
        let kinds = try #require(await store.taskKinds())
        #expect(kinds.map(\.kind) == ["slides"])
        #expect(kinds.first?.defaultQuantity == 20)
        #expect(kinds.first?.phases.first?.key == "outline")
    }
}
