import Foundation
import Testing
@testable import FELSMATA

private actor DeclineServer {
    private let sample: SampleServer
    private(set) var declined: [UUID] = []
    private var status = 200

    init(_ sample: SampleServer) { self.sample = sample }

    func answer(with status: Int) { self.status = status }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, url.path == "/v1/calls/not-started" else { return try await sample.respond(to: request) }
        let body = try JSONDecoder().decode([String: UUID].self, from: request.httpBody ?? Data())
        #expect(Set(body.keys) == ["actionId"])
        declined += body.values
        let reply = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
        return (Data(#"{"next":"keep"}"#.utf8), reply)
    }
}

/// 「今日はここまで」と休憩を、合意した開始の声かけに伝える。
@MainActor
struct WithdrawnStartTests {
    private struct Day {
        let store: Store
        let server: DeclineServer
        let now: Date

        /// 時刻は、いまからの分。
        @MainActor func agree(_ index: Int, in minutes: Double?) -> FocusTarget {
            store.tasks[index].plannedAt = minutes.map { now.addingTimeInterval($0 * 60) }
            let task = store.tasks[index]
            let action = store.plan?.decision?.blocks.first { $0.taskId == task.id && $0.agreed }?.actionId
                ?? task.actions.first { !$0.done }?.id
            return FocusTarget(taskID: task.id, nodeID: action ?? UUID())
        }
    }

    private func day(calls: Bool = false) async throws -> Day {
        let server = DeclineServer(SampleServer(now: SampleScene.firstPlan.now(), scene: .firstPlan))
        let sample = try #require(SampleData.store(scene: .firstPlan))
        let now = SampleScene.firstPlan.now()
        var sources = sample.sources
        sources.now = { now }
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { try await server.respond(to: $0) })
        let store = Store(api: api, database: sample.database, sources: sources)
        await store.load()
        if calls {
            store.profile?.ringForCalls = true
            store.callPrompts.choose(.normal)
        }
        #expect(store.sharesCallPlan == calls && store.tasks.count >= 3)
        for index in store.tasks.indices { store.tasks[index].plannedAt = nil }
        return Day(store: store, server: server, now: now)
    }

    @Test(arguments: [true, false])
    func stoppingATaskForTodayWithdrawsOnlyItsAgreedStart(calls: Bool) async throws {
        let day = try await day(calls: calls)
        let start = day.agree(0, in: -2)
        _ = day.agree(1, in: -2)
        await day.store.pauseForToday(start.taskID, paused: true)
        #expect(day.store.replies.pausedTaskIDs(at: day.now) == [start.taskID])
        #expect(await day.server.declined == [start.nodeID])
        await day.store.pauseForToday(start.taskID, paused: false)
        #expect(await day.server.declined == [start.nodeID])
    }

    @Test func stoppingATaskWithoutAnAgreedStartStaysOnThePhone() async throws {
        let day = try await day()
        let start = day.agree(0, in: nil)
        await day.store.pauseForToday(start.taskID, paused: true)
        #expect(day.store.replies.pausedTaskIDs(at: day.now) == [start.taskID])
        #expect(await day.server.declined.isEmpty)
    }

    @Test(arguments: [(404, false), (500, true)])
    func aFailureIsShownWithTheNewPlan(status: Int, warns: Bool) async throws {
        let day = try await day()
        await day.server.answer(with: status)
        let start = day.agree(0, in: -2)
        await day.store.pauseForToday(start.taskID, paused: true)
        let note = try #require(day.store.replies.note)
        #expect(note.hasSuffix("見送りを送れませんでした。通知が届くことがあります。") == warns)
        #expect(!note.hasPrefix("見送り") && day.store.replies.lastPause == start.taskID)
    }

    @Test(arguments: [true, false])
    func aRestWithdrawsTheStartsWhosePromptWouldInterruptIt(calls: Bool) async throws {
        let day = try await day(calls: calls)
        let interrupted = day.agree(0, in: 8)
        _ = day.agree(1, in: 12)
        _ = day.agree(2, in: -30)
        await day.store.feel(.tired(at: day.now))
        #expect(day.store.replies.restUntil(at: day.now) == day.now.addingTimeInterval(15 * 60))
        #expect(await day.server.declined == [interrupted.nodeID])
    }

    @Test func feelingBetterWithdrawsNothing() async throws {
        let day = try await day()
        _ = day.agree(0, in: 1)
        await day.store.feel(.good)
        #expect(await day.server.declined.isEmpty)
    }

    @Test func aBreakAfterFocusWithdrawsThePromptThatWaitedButNotTheFocusedOrLaterStart() async throws {
        let day = try await day()
        let focused = day.agree(0, in: 0)
        let waited = day.agree(1, in: 10)
        _ = day.agree(2, in: 40)
        day.store.startFocus(on: focused.taskID, nodeID: focused.nodeID, chosenMinutes: 25, now: day.now)
        try #require(day.store.focus == focused)
        let ended = day.now.addingTimeInterval(25 * 60)
        day.store.handleFocus(.tick, at: ended)
        #expect(await day.server.declined.isEmpty)
        await day.store.handleFocus(.takeBreak, at: ended.addingTimeInterval(10))?.value
        #expect(day.store.focusTracker.session?.phase == .resting)
        #expect(await day.server.declined == [waited.nodeID])
        day.store.handleFocus(.stop, at: ended.addingTimeInterval(20))
        await day.store.focusTracker.flush()?.value
    }
}
