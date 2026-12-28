import Foundation
import Testing
@testable import FELSMATA

private actor DeclineServer {
    private let sample: SampleServer
    private struct Decline: Decodable { let actionId: UUID; let until: String? }

    private(set) var declined: [UUID] = []
    private(set) var limits: [String?] = []
    /// 届いた順の「止める」と「戻す」。
    private(set) var order: [String] = []
    private var status = 200
    private var holds = false
    private var held: CheckedContinuation<Void, Never>?

    init(_ sample: SampleServer) { self.sample = sample }

    func answer(with status: Int) { self.status = status }
    /// 次の見送りを、`release` を呼ぶまで届く前で止める。
    func hold() { holds = true }
    var isHolding: Bool { held != nil }
    func release() {
        holds = false
        held?.resume()
        held = nil
    }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, url.path.hasPrefix("/v1/calls/not-started") else { return try await sample.respond(to: request) }
        if request.httpMethod == "DELETE" {
            order.append("戻す \(url.lastPathComponent)")
        } else {
            if holds { await withCheckedContinuation { held = $0 } }
            let body = try JSONDecoder().decode(Decline.self, from: request.httpBody ?? Data())
            declined.append(body.actionId)
            limits.append(body.until)
            order.append("止める \(body.actionId.uuidString.lowercased())")
        }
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
        #expect(await day.server.limits == [nil])
        await day.store.pauseForToday(start.taskID, paused: false)
        let action = start.nodeID.uuidString.lowercased()
        #expect(await day.server.order == ["止める \(action)", "戻す \(action)"])
    }

    @Test func returningToTodayWaitsForTheWithdrawalStillOnItsWay() async throws {
        let day = try await day()
        let start = day.agree(0, in: -2)
        await day.server.hold()
        let stopped = Task { await day.store.withdrawAgreedStart(of: start.taskID, at: day.now) }
        while await !day.server.isHolding { await Task.yield() }
        let returned = Task { await day.store.restoreAgreedStart(of: start.taskID, at: day.now) }
        for _ in 0..<200 { await Task.yield() }
        #expect(await day.server.order.isEmpty)
        await day.server.release()
        #expect(await stopped.value == nil)
        #expect(await returned.value == nil)
        let action = start.nodeID.uuidString.lowercased()
        #expect(await day.server.order == ["止める \(action)", "戻す \(action)"])
    }

    @Test func theSameStartIsReturnedAfterTheAppRestartsOrThePlanChanges() async throws {
        let day = try await day()
        let start = day.agree(0, in: -2)
        _ = await day.store.withdrawAgreedStart(of: start.taskID, at: day.now)
        let saved = try JSONEncoder().encode(day.store.replies.today)
        #expect(try JSONDecoder().decode(DayReplies.Today.self, from: saved) == day.store.replies.today)
        day.store.tasks[0].plannedAt = nil
        day.store.plan = nil
        _ = await day.store.restoreAgreedStart(of: start.taskID, at: day.now)
        #expect(await day.server.order.last == "戻す \(start.nodeID.uuidString.lowercased())")
        #expect(day.store.replies.withdrawnStart(of: start.taskID, at: day.now.addingTimeInterval(86_400)) == nil)
    }

    @Test(arguments: [(404, false), (500, true)])
    func aFailedReturnIsShownWithTheNewPlan(status: Int, warns: Bool) async throws {
        let day = try await day()
        let start = day.agree(0, in: -2)
        await day.store.pauseForToday(start.taskID, paused: true)
        await day.server.answer(with: status)
        await day.store.pauseForToday(start.taskID, paused: false)
        let note = try #require(day.store.replies.note)
        #expect(note.hasSuffix("元に戻したことを送れませんでした。通知が届かないことがあります。") == warns)
        #expect(day.store.replies.pausedTaskIDs(at: day.now).isEmpty)
    }

    @Test func stoppingATaskWithoutAnAgreedStartStaysOnThePhone() async throws {
        let day = try await day()
        let start = day.agree(0, in: nil)
        await day.store.pauseForToday(start.taskID, paused: true)
        #expect(day.store.replies.pausedTaskIDs(at: day.now) == [start.taskID])
        await day.store.pauseForToday(start.taskID, paused: false)
        #expect(await day.server.order.isEmpty)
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
    func aRestHoldsTheStartsWhosePromptWouldInterruptItUntilItEnds(calls: Bool) async throws {
        let day = try await day(calls: calls)
        let interrupted = day.agree(0, in: -8)
        _ = day.agree(1, in: 2)
        _ = day.agree(2, in: -30)
        await day.store.feel(.tired(at: day.now))
        let end = day.now.addingTimeInterval(15 * 60)
        #expect(day.store.replies.restUntil(at: day.now) == end)
        #expect(await day.server.declined == [interrupted.nodeID])
        let limit = try #require(await day.server.limits.first ?? nil)
        #expect(limit.hasSuffix("Z") && Timestamp.parse(limit) == Timestamp.parse(Timestamp.format(end)))
    }

    /// 控えめのときの声かけは、合意した開始の 20 分後に来る。
    @Test func aRestAlsoHoldsAStartWhosePromptComesLate() async throws {
        let day = try await day(calls: true)
        let late = day.agree(0, in: -17)
        await day.store.feel(.tired(at: day.now))
        #expect(await day.server.declined == [late.nodeID])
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
        let end = try #require(day.store.focusTracker.session?.restUntil)
        #expect(await day.server.limits == [Timestamp.format(end)])
        day.store.handleFocus(.stop, at: ended.addingTimeInterval(20))
        await day.store.focusTracker.flush()?.value
    }
}
