import Foundation
import Testing
@testable import FELSMATA

@MainActor
private final class PauseReview {
    let sample: Store
    let calls: FinishServer
    let initial: TasksResponse
    let pending: PendingReview
    let task: TaskDTO
    let action: TaskNode
    var now: Date
    var me: MeResponse
    var updated: TasksResponse
    var failReload = false
    var atApproval: (() -> Void)?
    var lastPlan: SamplePlanner.Input?

    init(replies: [(Int, String)] = [(200, #"{"applied":1}"#)]) async throws {
        let now = try #require(Timestamp.parse("2026-12-08T09:30:00+09:00"))
        let sample = try #require(SampleData.store(server: SampleServer(now: now, scene: .usual), scene: .usual))
        var me: MeResponse = try await sample.api.get("/v1/me")
        me.profile.aiConsentVersion = AIConsent.currentVersion
        me.profile.aiConsentAt = Timestamp.format(now)
        let initial: TasksResponse = try await sample.api.get("/v1/tasks")
        let task = try #require(initial.tasks.first)
        let index = try #require(task.fmTaskNodes?.firstIndex { $0.isAction && !$0.done })
        let action = try #require(task.fmTaskNodes?[index])
        let progress = CallActionProgressDTO(actionId: action.id, actionTitle: action.title, previous: 0,
                                             percent: 50, pauseOn: "2026-12-08")
        let call = CallDTO(id: UUID(), kind: "manual", startedAt: now.addingTimeInterval(-60), endedAt: now, summary: "")
        let row = CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: task.title,
                              detail: CallItemDetail(taskId: task.id, actionProgress: progress))
        let pending = PendingReview(call: call, items: [row])
        let finish = String(decoding: try APIClient.encoder.encode(pending), as: UTF8.self)
        self.calls = FinishServer(callID: call.id, finishReplies: [(200, finish)], applyReplies: replies,
                                  pending: #"{"calls":[\#(finish)]}"#)
        self.now = now
        self.me = me
        self.initial = initial
        self.pending = pending
        self.sample = sample
        self.task = task
        self.action = action
        updated = initial
        updated.tasks[0].fmTaskNodes?[index].progressPercent = 50
    }

    func store() -> Store {
        var sources = sample.sources
        sources.now = { self.now }
        sources.locationAvailable = { true }
        var api = sample.api
        api.transport = { try await self.respond(to: $0) }
        let store = Store(api: api, database: sample.database, sources: sources)
        store.profile = me.profile
        store.apply(initial, now: now)
        return store
    }

    private func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if path.hasSuffix("/apply") || path.hasSuffix("/finish") || path == "/v1/calls/pending" {
            let response = try await calls.respond(to: request)
            if path.hasSuffix("/apply") { atApproval?() }
            return response
        }
        let response = try await sample.api.transport(request)
        switch path {
        case "/v1/tasks":
            if failReload { throw APIClient.Failure.offline }
            return (try APIClient.encoder.encode(updated), response.1)
        case "/v1/me":
            return (try APIClient.encoder.encode(me), response.1)
        case "/v1/plan/today":
            lastPlan = try APIClient.decoder.decode(SamplePlanner.Input.self, from: request.httpBody ?? Data())
        default: break
        }
        return response
    }

    func accepted() async throws -> [[UUID]] {
        try await calls.applyBodies.map { data in
            let body = try JSONDecoder().decode([String: [UUID]].self, from: data)
            #expect(Set(body.keys) == ["acceptedIds"])
            return try #require(body["acceptedIds"])
        }
    }
}

@MainActor
struct CallProgressPauseTests {
    @Test func finishOffersOnePhoneOnlyChoiceAndReplansJustThatTaskUntilFour() async throws {
        let review = try await PauseReview()
        let store = review.store()
        let record = TranscriptRecord(callId: review.pending.call.id.uuidString, at: review.now, text: "")
        let session = CallSession(resuming: record, store: store)
        await session.finish()
        try #require(session.items.count == 1)
        #expect(session.items[0].on && session.items[0].pause?.selected == true)
        #expect(session.requiresPhoneReview)
        #expect(!(await session.apply(fromWatch: true)))
        #expect(await review.calls.applyBodies.isEmpty)
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)

        let start = FocusReminders.Start(taskID: review.task.id, nodeID: review.action.id)
        let prompt = PlaceSuggestion(id: UUID(), owner: review.me.profile.userId, start: start,
                                     notice: .init(title: "", body: ""))
        var removed: [UUID] = []
        store.placeSuggestions.notifications.remove = { removed.append($0) }
        store.placeSuggestions.show(prompt)
        #expect(await session.apply())
        #expect(try await review.accepted() == [review.pending.items.map(\.id)])
        let task = try #require(store.task(review.task.id))
        #expect(task.pendingAction(review.action.id)?.checkpoint == .halfway)
        #expect(task.dueAt == review.task.dueAt && task.plannedAt == review.task.plannedAt)
        #expect(store.replies.pausedTaskIDs(at: review.now) == [task.id])
        #expect(store.placeSuggestions.current == nil && removed == [prompt.owner])
        #expect(!store.maySuggest(start, at: review.now))
        let other = try #require(store.tasks.first { $0.id != task.id })
        #expect(store.maySuggest(.init(taskID: other.id), at: review.now))
        let reminders = store.reminderRows(store.taskRows, at: review.now).map(\.id)
        #expect(!reminders.contains(task.id) && reminders.contains(other.id))
        #expect(store.nextAction?.task.id != task.id)
        let excluded = try #require(review.lastPlan?.declined)
        #expect(Set(excluded.map(\.actionId)) == Set(task.actions.filter { !$0.done }.map(\.id)))
        let boundary = try #require(Timestamp.parse("2026-12-09T04:00:00+09:00"))
        #expect(excluded.allSatisfy { $0.until == boundary })
        #expect(store.replies.pausedTaskIDs(at: boundary).isEmpty)

        await store.pauseForToday(task.id, paused: false)
        #expect(store.maySuggest(start, at: review.now))
        #expect(store.nextAction?.task.id == task.id)
        #expect(!(await session.apply()))
        #expect(await review.calls.applyBodies.count == 1)
        let replay = CallSession(reviewing: review.pending, store: store)
        #expect(replay.items.first?.pause == nil)
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
    }

    @Test(arguments: [true, false])
    func progressWithoutPauseUsesTheSameServerRequest(explicit: Bool) async throws {
        let review = try await PauseReview()
        let store = review.store()
        var pending = review.pending
        if !explicit { pending.items[0].detail.actionProgress?.pauseOn = nil }
        let session = CallSession(reviewing: pending, store: store)
        #expect(session.requiresPhoneReview == explicit)
        if explicit { session.items[0].pause?.selected = false }
        #expect(ReviewSelection(session.items).pause == nil)
        #expect(await session.apply(fromWatch: !explicit))
        #expect(try await review.accepted() == [pending.items.map(\.id)])
        #expect(store.task(review.task.id)?.pendingAction(review.action.id)?.checkpoint == .halfway)
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
    }

    @Test func rejectingProgressRemovesThePauseAndSkippingCannotBeReplayed() async throws {
        let review = try await PauseReview(replies: [(200, #"{"applied":0}"#)])
        let store = review.store()
        let session = CallSession(reviewing: review.pending, store: store)
        session.items[0].on = false
        let selected = ReviewSelection(session.items)
        #expect(selected.ids.isEmpty && selected.pause == nil)
        session.items[0].on = true
        #expect(session.items[0].pause?.selected == false)
        session.items[0].pause?.selected = true
        await session.skipAll()
        #expect(!(await session.apply()))
        #expect(try await review.accepted() == [[]])
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
    }

    @Test(arguments: [(503, #"{"error":"offline"}"#), (200, #"{"applied":0}"#)])
    func onlyFullApprovalPausesOnce(status: Int, body: String) async throws {
        let review = try await PauseReview(replies: [(status, body), (200, #"{"applied":1}"#)])
        let store = review.store()
        let session = CallSession(reviewing: review.pending, store: store)
        #expect(!(await session.apply()))
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty && review.lastPlan == nil)
        #expect(await session.apply())
        #expect(store.replies.pausedTaskIDs(at: review.now) == [review.task.id])
        #expect(!(await session.apply()))
        #expect(try await review.accepted() == Array(repeating: review.pending.items.map(\.id), count: 2))
    }

    @Test func failedReloadCanRetryWithoutSendingApprovalAgain() async throws {
        let review = try await PauseReview()
        let store = review.store()
        let session = CallSession(reviewing: review.pending, store: store)
        review.failReload = true
        #expect(!(await session.apply()))
        #expect(session.selectionLocked && session.applyFailure != nil)
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
        review.failReload = false
        #expect(await session.apply())
        #expect(store.replies.pausedTaskIDs(at: review.now) == [review.task.id])
        #expect(await review.calls.applyBodies.count == 1)
    }

    @Test func aFailedSendLeavesTheChoiceEditableForRetry() async throws {
        let review = try await PauseReview(replies: [(503, "{}"), (200, #"{"applied":1}"#)])
        let store = review.store()
        let session = CallSession(reviewing: review.pending, store: store)
        #expect(!(await session.apply()))
        #expect(!session.selectionLocked)
        session.items[0].pause?.selected = false
        #expect(await session.apply())
        #expect(store.task(review.task.id)?.pendingAction(review.action.id)?.checkpoint == .halfway)
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
    }

    @Test(arguments: ["conflict", "call_items_changed"])
    func aConflictNeverReselectsPause(code: String) async throws {
        let review = try await PauseReview(replies: [(409, #"{"error":"\#(code)"}"#), (200, #"{"applied":1}"#)])
        let store = review.store()
        let session = CallSession(reviewing: review.pending, store: store)
        #expect(!(await session.apply()))
        #expect(ReviewSelection(session.items).pause == nil)
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
        session.items[0].on = true
        #expect(await session.apply())
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
    }

    @Test func uncheckingOneProgressItemStillAppliesOtherSelections() async throws {
        let review = try await PauseReview()
        let store = review.store()
        review.updated = review.initial
        var pending = review.pending
        let other = CallItemDTO(id: UUID(), callId: pending.call.id, itemGroup: "task",
                                title: "机を片づける", detail: CallItemDetail())
        pending.items.append(other)
        let session = CallSession(reviewing: pending, store: store)
        #expect(session.items[0].pause?.selected == true)
        session.items[0].on = false
        #expect(await session.apply())
        #expect(try await review.accepted() == [[other.id]])
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
    }

    @Test func onlyMatchingUnambiguousProgressFromThisCallAndPlanDayOffersPause() async throws {
        let review = try await PauseReview()
        let store = review.store()
        func offered(_ pending: PendingReview) -> Bool {
            CallSession(reviewing: pending, store: store).items.contains { $0.pause != nil }
        }
        #expect(offered(review.pending))
        var pending = review.pending
        pending.call.startedAt = review.now.addingTimeInterval(-86_400)
        #expect(!offered(pending))
        pending = review.pending
        pending.items[0].callId = UUID()
        #expect(!offered(pending))
        for day in ["", "2026-12-07", "2026-12-09", "2026-12-8"] {
            pending = review.pending
            pending.items[0].detail.actionProgress?.pauseOn = day
            #expect(!offered(pending))
        }
        pending = review.pending
        var duplicate = pending.items[0]
        duplicate.id = UUID()
        pending.items.append(duplicate)
        #expect(!offered(pending))
        pending = review.pending
        pending.items[0].detail.taskId = UUID()
        #expect(!offered(pending))
        pending = review.pending
        pending.items[0].title = "別のタスク"
        #expect(!offered(pending))
        pending = review.pending
        pending.items[0].detail.taskTitle = "別のタスク"
        #expect(!offered(pending))
        for (id, title, previous) in [(UUID(), review.action.title, 0), (review.action.id, "別の行動", 0),
                                      (review.action.id, review.action.title, 25)] {
            pending = review.pending
            pending.items[0].detail.actionProgress = .init(actionId: id, actionTitle: title, previous: previous,
                                                          percent: 50, pauseOn: "2026-12-08")
            #expect(!offered(pending))
        }
        store.profile = nil
        #expect(!offered(review.pending))
        let other = Store(api: store.api, database: try LocalDatabase(path: nil, owner: UUID()), sources: store.sources)
        other.profile = review.me.profile
        other.apply(review.initial, now: review.now)
        #expect(CallSession(reviewing: review.pending, store: other).items.first?.pause == nil)
    }

    @Test func aCurrentlyFixedDueActiveOrAlreadyPausedTaskIsNeverPreselected() async throws {
        let review = try await PauseReview()
        let store = review.store()
        func offered() -> Bool {
            CallSession(reviewing: review.pending, store: store).items.first?.pause != nil
        }
        store.tasks[0].plannedAt = review.now
        #expect(!offered())
        store.tasks[0].plannedAt = nil
        store.tasks[0].dueAt = review.now.addingTimeInterval(3600)
        #expect(!offered())
        store.tasks[0].dueAt = review.task.dueAt
        store.editingTrees.insert(review.task.id)
        #expect(!offered())
        store.editingTrees.remove(review.task.id)
        store.replies.setPaused(true, taskID: review.task.id, at: review.now)
        #expect(!offered())
        store.replies.setPaused(false, taskID: review.task.id, at: review.now)
        #expect(offered())
        let session = CallSession(reviewing: review.pending, store: store)
        store.startFocus(on: review.task.id, nodeID: review.action.id, now: review.now)
        #expect(!offered())
        session.refreshPauseOption()
        #expect(session.items.first?.pause == nil)
        #expect(session.items.first?.on == true)
    }

    @Test(arguments: [false, true])
    func midnightIsStillTodayButFourExpiresEvenDuringApproval(whileSending: Bool) async throws {
        let review = try await PauseReview()
        let boundary = try #require(Timestamp.parse("2026-12-09T04:00:00+09:00"))
        review.now = boundary.addingTimeInterval(-1)
        let store = review.store()
        let session = CallSession(reviewing: review.pending, store: store)
        try #require(session.items.first?.pause?.selected == true)
        if whileSending {
            review.atApproval = { [weak review] in review?.now = boundary }
        } else {
            review.now = boundary
        }
        #expect(await session.apply())
        #expect(store.task(review.task.id)?.pendingAction(review.action.id)?.checkpoint == .halfway)
        #expect(store.replies.pausedTaskIDs(at: boundary).isEmpty)
        #expect(store.replies.pausedTaskIDs(at: boundary.addingTimeInterval(-1)).isEmpty)
    }

    enum Change: CaseIterable {
        case newOwner, signedOut, due, fixed, active, renamed, removed, changedProgress, completed
    }

    @Test(arguments: Change.allCases)
    func approvalCannotPauseAChangedTarget(change: Change) async throws {
        let review = try await PauseReview()
        let store = review.store()
        let session = CallSession(reviewing: review.pending, store: store)
        try #require(session.items.first?.pause?.selected == true)
        let index = try #require(review.task.fmTaskNodes?.firstIndex { $0.id == review.action.id })
        switch change {
        case .newOwner: review.me.profile.userId = UUID()
        case .signedOut: review.atApproval = { [weak store] in store?.schedulingStopped = true }
        case .due: review.updated.tasks[0].dueAt = review.now.addingTimeInterval(300)
        case .fixed: review.updated.tasks[0].plannedAt = review.now.addingTimeInterval(120)
        case .active:
            let target = FocusTarget(taskID: review.task.id, nodeID: review.action.id)
            review.atApproval = { [weak store] in store?.focusTracker.start(target, at: .now) }
        case .renamed: review.updated.tasks[0].fmTaskNodes?[index].title = "別の行動"
        case .removed: review.updated.tasks.removeFirst()
        case .changedProgress: review.updated.tasks[0].fmTaskNodes?[index].progressPercent = 75
        case .completed: review.updated.tasks[0].fmTaskNodes?[index].doneAt = review.now
        }
        #expect(await session.apply())
        #expect(store.replies.pausedTaskIDs(at: review.now).isEmpty)
    }
}
