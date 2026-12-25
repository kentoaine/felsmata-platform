import Foundation
import SwiftUI
import Testing
@testable import FELSMATA

struct TaskImportTests {
    @Test func googleTasksSkipCompletedAndBlank() {
        let page: [String: Any] = ["items": [
            ["title": " レポートを出す ", "status": "needsAction", "due": "2026-12-10T00:00:00.000Z"],
            ["title": "終わったもの", "status": "completed"],
            ["title": "   ", "status": "needsAction"],
        ]]
        let found = TaskImport.parseGoogleTasks(page)
        #expect(found.map(\.title) == ["レポートを出す"])
        #expect(found.first?.dueAt == Timestamp.parse("2026-12-10T00:00:00Z"))
    }

    @Test func googleTasksKeepTheirSourceID() {
        let found = TaskImport.parseGoogleTasks(["items": [["id": "g-1", "title": "読む", "status": "needsAction"]]])
        #expect(found.first?.externalId == "google:g-1")
    }

    @Test func notionRowsBecomeTasksWithGoalAndCategory() throws {
        let rows = try APIClient.decoder.decode([NotionRow].self, from: Data("""
        [{"externalId":"notion:p-1","title":"統計の課題","dueAt":"2026-12-15T14:59:00.000Z","goal":"第3章の演習","labels":["授業","統計学"]}]
        """.utf8))
        let candidate = try #require(TaskImport.candidates(rows).first)
        let statistics = TaskCategory(serverID: UUID(), name: "統計学", color: .clear)
        let input = TaskImport.input(for: candidate, categories: [TaskCategory(serverID: UUID(), name: "研究", color: .clear), statistics])
        #expect(input.categoryId == statistics.serverID)
        #expect(input.goal == "第3章の演習")
        #expect(input.externalId == "notion:p-1")
        #expect(input.source == "import")
        #expect(input.dueAt == Timestamp.parse("2026-12-15T14:59:00Z"))
    }

    @Test func notionReplyNeedsCodeAndState() throws {
        func url(_ text: String) throws -> URL { try #require(URL(string: text)) }
        let reply = try TaskImport.notionReply(try url("felsmata://notion?code=c-1&state=s-1"))
        #expect(reply.code == "c-1" && reply.state == "s-1")
        let denied = try url("felsmata://notion?error=denied")
        let noState = try url("felsmata://notion?code=c-1")
        let otherHost = try url("felsmata://other?code=c-1&state=s-1")
        #expect(throws: AuthFailure.cancelled) { try TaskImport.notionReply(denied) }
        #expect(throws: AuthFailure.failed) { try TaskImport.notionReply(noState) }
        #expect(throws: AuthFailure.failed) { try TaskImport.notionReply(otherHost) }
    }
}

struct MemoryIndexTests {
    @Test func replayedChangesReplaceIndexedTextAndRemoveOldMatches() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        let old = "前の版の教材を使っている"
        let gone = "金曜の夕方は演習がある"
        try index.remember([old, gone])
        let edits = [MemoryIndex.Change(before: old, after: "教材は新版"), MemoryIndex.Change(before: gone)]
        for _ in 1...2 { try index.remember(changes: edits) }
        #expect(try index.all().map(\.body) == ["教材は新版"])
        #expect(try index.search("金曜の夕方").isEmpty)
        #expect(try index.search("教材は新版").first == "教材は新版")
    }

    @Test func oldLongBodiesAreMatchedAsIndexedWhenUpdatingOrRemoving() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        let old = String(repeating: "資料", count: 160)
        try index.remember([old, old])
        #expect(try index.all().count == 1)
        try index.remember(changes: [.init(before: old)])
        #expect(try index.all().isEmpty)
    }

    @Test func findsTheClosestSentence() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["明日の発表資料のスライドを仕上げたい", "週末は実家に帰って犬の散歩をする", "短い"])
        try index.remember(["明日の発表資料のスライドを仕上げたい"])
        #expect(try index.all().count == 2)
        #expect(try index.search("発表資料のスライド").first == "明日の発表資料のスライドを仕上げたい")
    }

    @Test func forgetRemovesASentence() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.remember(["夜は23時までに作業を切り上げたい"])
        let id = try #require(try index.all().first?.id)
        try index.forget(id)
        #expect(try index.all().isEmpty)
    }
}

struct WireTests {
    @Test func metricSourcesUseSnakeCaseOnTheWire() throws {
        let json = Data(#"{"sleep":"oura","hrv":"apple","resting_heart_rate":"oura"}"#.utf8)
        let sources = try APIClient.decoder.decode(MetricSources.self, from: json)
        #expect(sources.restingHeartRate == "oura")
        #expect(sources.sleep == "oura")
        let encoded = String(decoding: try APIClient.encoder.encode(sources), as: UTF8.self)
        #expect(encoded.contains("resting_heart_rate"))
    }

    @Test func readsTheProfileRowAsTheServerSendsIt() throws {
        let json = Data(#"""
        {"profile":{"user_id":"0b9f6c0e-1a2b-4c3d-8e4f-5a6b7c8d9e0f","display_name":"","life_context":"",
        "bedtime_minutes":1440,"wake_minutes":450,"morning_call_minutes":null,"evening_call_minutes":null,
        "metric_sources":{"sleep":"oura","hrv":"apple","resting_heart_rate":"apple"},"onboarded_at":null},"categories":[]}
        """#.utf8)
        let me = try APIClient.decoder.decode(MeResponse.self, from: json)
        #expect(me.profile.bedtimeMinutes == 1440)
        #expect(me.profile.onboardedAt == nil)
        #expect(me.profile.metricSources.restingHeartRate == "apple")
    }

    @Test func failureNotesNameWhereItStopped() {
        #expect(APIClient.Failure.note(for: APIClient.Failure.server(status: 502, code: "database_error")) == "サーバー 502 database_error")
        #expect(APIClient.Failure.note(for: APIClient.Failure.signedOut(response: .invalidToken)) == "サインインの確認に失敗（401）")
        #expect(APIClient.Failure.note(for: APIClient.Failure.offline) == "通信できない")
    }

    @Test func timestampsAcceptFractionalSeconds() {
        #expect(Timestamp.parse("2026-12-07T01:02:03.456789+00:00") == Timestamp.parse("2026-12-07T01:02:03Z"))
        #expect(Timestamp.parse("なし") == nil)
    }
}

@MainActor
struct StoreTests {
    @Test func decomposeFailureTracksTheLatestTaskResponse() throws {
        let store = try #require(SampleData.store())
        let id = UUID()
        var fields: [String: Any] = [
            "id": id.uuidString, "title": "資料を読む", "goal": "", "load": "normal",
            "status": "open", "source": "call", "created_at": "2026-12-09T00:00:00Z", "fm_task_steps": [],
        ]
        let responses: [Bool?] = [nil, true, false]
        for flag in responses {
            fields["decompose_failed"] = flag
            let data = try JSONSerialization.data(withJSONObject: fields)
            let row = try APIClient.decoder.decode(TaskDTO.self, from: data)
            #expect(row.decomposeFailed == flag)
            store.mergeTasks([row])
            #expect(store.task(id)?.decomposeFailed == (flag ?? false))
        }
    }

    @Test func loadsTasksAndInboxFromTheServer() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        #expect(store.isLoaded)
        #expect(store.inbox.count == 2)
        #expect(store.tasks.count == 3)
        #expect(store.nextAction != nil)
        #expect(store.metrics.last { $0.day == Timestamp.day(store.sources.now()) }?.score != nil)
    }

    @Test func chipCountsTrackTheLastActionAndExcludeInbox() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.tasks.first { $0.actions.count == 1 })
        let action = try #require(task.actions.first(where: { !$0.done }))
        func counts() -> [Int] {
            let listing = TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now)
            return TaskState.allCases.map { listing.count(for: $0) }
        }
        #expect(counts() == [2, 1, 0])
        store.toggle(action: action.id, in: task.id)
        #expect(counts() == [1, 1, 1])
        let undo = try #require(store.toggle(action: action.id, in: task.id))
        #expect(counts() == [2, 1, 0])
        await undo.value
        await store.load()
        #expect(store.task(task.id)?.actions.first(where: { !$0.done }) == action)
        #expect(counts() == [2, 1, 0])
        #expect(store.inbox.count == 2)
    }

    @Test(arguments: [false, true]) func swipeKeepsItsPositionUntilUndoOrExpiry(waitForSave: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let card = try #require(store.tasks.first { $0.state == .inProgress })
        func listing(_ retained: TaskListing.CardPosition? = nil) -> TaskListing {
            TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now, retained: retained)
        }
        let position = try #require(listing().sections.compactMap { $0.position(of: card) }.first)
        let save = try #require(store.complete(card.id))
        if waitForSave { await save.value }
        #expect(store.task(card.id)?.doneCount == card.actions.count)
        #expect(listing(position).displayedCompletion == position)
        #expect(listing(position).sections.first { $0.kind == position.kind }?.tasks[position.index].id == card.id)
        #expect(listing().sections.last?.kind == .done)
        #expect(listing().sections.last?.tasks.map(\.id) == [card.id])
        let done = try #require(store.task(card.id))
        let undo = try #require(store.complete(card.id, undo: done.actionsToReopen(retained: position)))
        #expect(listing(position).displayedCompletion == nil)
        #expect(store.task(card.id)?.actions == card.actions)
        await undo.value
        await store.load()
        #expect(store.task(card.id) == card)
        #expect(listing().count(for: .done) == 0)
        #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/tasks/") }.count == 2)
    }

    @Test(arguments: [false, true])
    func reopeningAfterExpirySurvivesReload(completedByActions: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        let card = try #require(store.tasks.first { $0.state == .inProgress })
        if completedByActions {
            for action in card.actions where !action.done {
                let save = try #require(store.toggle(action: action.id, in: card.id))
                await save.value
            }
        } else {
            let save = try #require(store.complete(card.id))
            await save.value
        }
        await store.load()
        let done = try #require(store.task(card.id))
        try #require(done.isDone)
        let reopen = try #require(store.complete(card.id, undo: done.actionsToReopen(retained: nil)))
        #expect(store.task(card.id)?.isDone == false)
        await reopen.value
        await store.load()
        let reopened = try #require(store.task(card.id))
        #expect(!reopened.isDone)
        #expect(reopened.completedAt == nil)
        if completedByActions {
            #expect(reopened.doneCount == card.actions.count - 1)
            #expect(reopened.actions.first(where: { !$0.done })?.id == card.actions.last?.id)
        } else {
            #expect(reopened.actions == card.actions)
            #expect(await server.requests.filter { $0.hasPrefix("PATCH /v1/nodes/") }.isEmpty)
        }
    }

    @Test(arguments: [false, true]) func rollsBackCompletionWhenThePatchAndReloadFail(direct: Bool) async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        #expect(store.isLoaded && !store.failed)
        let task = try #require(store.tasks.first { $0.actions.count == 1 })
        let action = try #require(task.actions.first(where: { !$0.done }))
        func completedCount() -> Int {
            TaskListing(tasks: store.tasks, category: nil, state: nil, now: .now).count(for: .done)
        }
        let before = completedCount()
        await server.disconnect()

        let write = try #require(direct ? store.complete(task.id) : store.toggle(action: action.id, in: task.id))
        #expect(store.task(task.id)?.isDone == true)
        #expect(completedCount() == before + 1)
        await write.value

        #expect(store.failed && store.failureNote == "通信できない")
        #expect(store.task(task.id)?.isDone == false)
        #expect(store.task(task.id)?.actions.first(where: { !$0.done }) == action)
        #expect(completedCount() == before)
        let requests = await server.requests
        let target = direct ? "tasks/\(task.id)" : "nodes/\(action.id)"
        #expect(requests.contains("PATCH /v1/\(target.lowercased())"))
    }

    @Test func lastActionFinishedInFocusCanBeUndoneOnItsOriginalCard() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let task = try #require(store.tasks.first { $0.actions.count == 1 })
        func listing(retained: TaskListing.CardPosition? = nil) -> TaskListing {
            TaskListing(tasks: store.tasks, category: nil, state: task.state, now: .now, retained: retained)
        }
        let origin = try #require(listing().sections.compactMap { $0.position(of: task) }.first)
        store.startFocus(from: FocusReminders.Start(taskID: task.id))
        let focus = try #require(store.focus)
        #expect(listing(retained: origin).displayedCompletion == nil)
        let finish = try #require(store.handleFocus(.done))
        await finish.value
        store.handleFocus(.stop)
        let result = listing(retained: origin)
        #expect(result.displayedCompletion == origin)
        let section = try #require(result.sections.first { $0.kind == origin.kind })
        #expect(section.tasks.dropFirst(origin.index).first?.id == task.id)
        let undo = try #require(store.toggle(action: focus.nodeID, in: focus.taskID))
        await undo.value
        #expect(store.task(task.id)?.isDone == false)
    }

    @Test func keepsTheReasonWhenTheFirstLoadFails() async throws {
        let store = try #require(SampleData.store(offline: true))
        await store.load()
        #expect(!store.isLoaded)
        #expect(store.failed)
        #expect(store.failureNote == "通信できない")
    }

    @Test func deniedMicrophoneStopsCallStartupAndRecordsElapsedTime() async throws {
        let store = try #require(SampleData.store())
        let session = CallSession(kind: .manual, store: store)
        await session.start { false }
        let failure = try #require(session.startFailure)
        #expect(session.phase == .failed)
        #expect(failure.reason == .micDenied)
        #expect(failure.stage == .microphone)
        #expect(failure.elapsedMilliseconds >= 0)
    }
}
