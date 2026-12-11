import Foundation
import Testing
@testable import FELSMATA

private actor AddServer {
    private(set) var requests: [(method: String, path: String, body: Data)] = []
    private let taskID: UUID
    private let kindsStatus: Int
    private let decomposeStatus: Int

    init(taskID: UUID, kindsStatus: Int = 200, decomposeStatus: Int = 200) {
        self.taskID = taskID
        self.kindsStatus = kindsStatus
        self.decomposeStatus = decomposeStatus
    }

    private func row(title: String, phases: Bool) -> String {
        let id = taskID.uuidString.lowercased()
        let phaseRows = phases
            ? #"[{"id":"00000000-0000-0000-0000-000000000001","task_id":"\#(id)","phase_key":"outline","title":"構成を決める","todo":"","minutes":30,"base_minutes":30,"load":"heavy","position":0,"skipped":false}]"#
            : "[]"
        return #"{"id":"\#(id)","category_id":null,"title":"\#(title)","goal":"","due_at":null,"load":"normal","status":"open","source":"manual","created_at":"2026-12-11T00:00:00Z","completed_at":null,"decompose_failed":false,"kind":"slides","quantity":20,"estimate_minutes":180,"estimate_source":"table","fm_task_phases":\#(phaseRows),"fm_task_steps":[]}"#
    }

    func respond(to request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        let method = request.httpMethod ?? ""
        requests.append((method, path, request.httpBody ?? Data()))
        var reply = (status: 200, body: "{}")
        if path.hasSuffix("/task-kinds") {
            reply = (kindsStatus, #"{"kinds":[{"kind":"slides","label":"スライド","unit":"枚","default_quantity":20,"max_quantity":200,"phases":[{"key":"outline","name":"構成を決める","todo":"","skippable":false}],"sources":[]}]}"#)
        } else if path.hasSuffix("/decompose") {
            reply = (decomposeStatus, decomposeStatus == 200 ? row(title: "具体化した題名", phases: true) : "{}")
        } else if path.hasSuffix("/tasks"), method == "POST" {
            reply = (201, row(title: "ゼミ発表", phases: true))
        } else if path.hasSuffix("/estimate") {
            reply = (200, #"{"kind":"slides","quantity":20,"totalMinutes":180,"capped":false,"phases":[{"key":"outline","name":"構成を決める","minutes":30,"skipped":false}]}"#)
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

    @Test(arguments: [(180, false, "約3時間"), (150, false, "約2時間半"), (45, false, "約45分"), (60, false, "約1時間"),
                      (2400, true, "40時間+")])
    func estimateTextIsShortAndNumeric(minutes: Int, capped: Bool, expected: String) {
        #expect(TaskEstimateDTO.text(totalMinutes: minutes, capped: capped) == expected)
    }
}

struct PhaseBandTests {
    private func segment(_ minutes: Int, done: Int = 0, skipped: Bool = false) -> PhaseBandSegment {
        PhaseBandSegment(id: UUID(), name: "工程", minutes: minutes, doneMinutes: done, skipped: skipped)
    }

    @Test func widthsFollowMinutesAndKeepSkippedPhasesThin() {
        let segments = [segment(30), segment(60), segment(30, skipped: true)]
        let widths = PhaseBandBar.widths(for: segments, in: 300)

        #expect(widths[2] == PhaseBandBar.skippedWidth)
        #expect(abs(widths[1] - widths[0] * 2) < 0.001)
        #expect(widths.reduce(0, +) + 2 * PhaseBandBar.spacing <= 300.001)
    }

    @Test func tinyPhasesNeverOverflowTheBar() {
        let segments = [segment(2000)] + (0..<30).map { _ in segment(5) }
        let widths = PhaseBandBar.widths(for: segments, in: 200)

        #expect(widths.reduce(0, +) + 30 * PhaseBandBar.spacing <= 200.001)
        #expect(widths.allSatisfy { $0 > 0 })
    }

    @Test func fractionCountsOnlyDoneStepsOfThePhase() throws {
        let phaseA = UUID()
        let phaseB = UUID()
        let task = TaskItem(
            id: UUID(), title: "発表", isPlannedToday: false, category: "", statusIsDone: false,
            subs: [SubTask(id: UUID(), title: "a1", minutes: 15, done: true, phaseId: phaseA),
                   SubTask(id: UUID(), title: "a2", minutes: 15, done: false, phaseId: phaseA),
                   SubTask(id: UUID(), title: "b1", minutes: 25, done: true, phaseId: phaseB),
                   SubTask(id: UUID(), title: "x", minutes: 25, done: true, phaseId: nil)],
            phases: [TaskPhase(id: phaseA, name: "構成", minutes: 30, skipped: false),
                     TaskPhase(id: phaseB, name: "清書", minutes: 25, skipped: true)])

        let bands = task.phaseBands
        #expect(bands.map(\.doneMinutes) == [15, 25])
        #expect(bands[0].fraction == 0.5)
        #expect(PhaseBandBar.summary(bands) == "工程1つ、全体30分のうち15分が完了")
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

    @Test func kindedTaskIsCreatedThenRefinedInTheBackground() async throws {
        let id = UUID()
        let server = AddServer(taskID: id)
        let store = try store(server)
        var draft = TaskAddDraft()
        draft.title = "ゼミ発表"
        draft.kind = .fixed("slides")
        draft.quantityText = "20"

        let background = try await store.addTask(draft.input(categoryID: nil))
        #expect(store.tasks.map(\.title) == ["ゼミ発表"])
        #expect(store.tasks.first?.phases.map(\.name) == ["構成を決める"])

        await background.value
        let paths = await server.requests.map(\.path)
        #expect(paths.contains("/v1/tasks/\(id.uuidString.lowercased())/decompose"))
        #expect(store.tasks.map(\.title) == ["具体化した題名"])
    }

    @Test func stepsAreLockedWhileTheBackgroundRefinementRuns() async throws {
        let id = UUID()
        let server = AddServer(taskID: id)
        let store = try store(server)
        var draft = TaskAddDraft()
        draft.title = "ゼミ発表"
        draft.kind = .fixed("slides")

        let background = try await store.addTask(draft.input(categoryID: nil))
        #expect(store.redecomposing.contains(id))
        let before = await server.requests.count
        store.decompose(id)
        await background.value
        let paths = await server.requests.map(\.path)
        #expect(paths.dropFirst(before).filter { $0.hasSuffix("/decompose") }.count == 1)
        #expect(store.redecomposing.isEmpty)
    }

    @Test func failedRefinementKeepsTheSkeletonWithoutRaisingAnError() async throws {
        let server = AddServer(taskID: UUID(), decomposeStatus: 502)
        let store = try store(server)
        var draft = TaskAddDraft()
        draft.title = "ゼミ発表"
        draft.kind = .auto

        let background = try await store.addTask(draft.input(categoryID: nil))
        await background.value

        #expect(store.tasks.map(\.title) == ["ゼミ発表"])
        #expect(!store.failed)
    }

    @Test func plainTaskIsNotDecomposedAgain() async throws {
        let server = AddServer(taskID: UUID())
        let store = try store(server)
        var draft = TaskAddDraft()
        draft.title = "メール返信"

        let background = try await store.addTask(draft.input(categoryID: nil))
        await background.value

        let paths = await server.requests.map(\.path)
        #expect(!paths.contains { $0.hasSuffix("/decompose") })
    }

    @Test func unreadableKindTableFallsBackToNil() async throws {
        let store = try store(AddServer(taskID: UUID(), kindsStatus: 404))
        #expect(await store.taskKinds() == nil)
    }

    @Test func kindTableAndEstimateAreReadAsTheServerSendsThem() async throws {
        let store = try store(AddServer(taskID: UUID()))
        let kinds = try #require(await store.taskKinds())
        #expect(kinds.map(\.kind) == ["slides"])
        #expect(kinds.first?.defaultQuantity == 20)

        let estimate = try #require(await store.estimate(kind: "slides", quantity: 20))
        #expect(estimate.text == "約3時間")
    }
}
