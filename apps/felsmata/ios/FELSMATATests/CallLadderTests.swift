import Foundation
import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct CallLadderTests {
    @Test func finishHonorsOnlyThisCallsQuietDateForTodayOrItsPlanDay() async throws {
        let now = try #require(Timestamp.parse("2026-12-26T02:30:00+09:00"))
        let id = UUID()
        let cases: [(UUID, String?, Bool)] = [
            (id, Timestamp.day(now), true), (id, Timestamp.planDay(now), true),
            (id, "2026-12-24", false), (id, "2026-12-27", false),
            (id, nil, false), (UUID(), Timestamp.day(now), false)
        ]
        for (returned, date, quiet) in cases {
            let call = ["id": returned.uuidString, "kind": "manual", "started_at": Timestamp.format(now),
                        "ended_at": Timestamp.format(now), "summary": ""]
            var body: [String: Any] = ["call": call, "items": []]
            body["quietPlanDate"] = date
            let json = String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
            let server = FinishServer(callID: id, finishReplies: [(200, json)])
            let base = try #require(SampleData.store())
            var api = base.api
            api.transport = { try await server.respond(to: $0) }
            var sources = base.sources
            sources.now = { now }
            let store = Store(api: api, database: base.database, sources: sources)
            let record = TranscriptRecord(callId: id.uuidString, at: now, text: "", conversationId: nil)
            let session = CallSession(resuming: record, store: store)
            await session.finish()
            #expect(session.finishFailure == nil)
            #expect(store.callPrompts.isQuiet(at: now) == quiet)
            #expect(store.callPrompts.choice == .undecided)
        }
    }

    @Test(.timeLimit(.minutes(1))) func resumeWaitsForTheServerAndIgnoresRepeatedTaps() async throws {
        let server = SampleServer(demo: .prompts)
        let base = try #require(SampleData.store(server: server))
        let started = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        var api = base.api
        api.transport = { request in
            let reply = try await server.respond(to: request)
            if request.url?.path == "/v1/calls/quiet" {
                #expect(request.httpBody == nil && request.httpMethod == "DELETE")
                #expect(reply.1.statusCode == 204)
                started.continuation.finish()
                for await _ in release.stream {}
            }
            return reply
        }
        let store = Store(api: api, database: base.database, sources: base.sources)
        await store.load()
        let now = store.sources.now()
        store.callPrompts.setQuiet(true, at: now)
        let first = Task { await store.resumeCallsToday() }
        for await _ in started.stream {}
        #expect(store.callPrompts.isQuiet(at: now))
        let second = Task { await store.resumeCallsToday() }
        release.continuation.finish()
        await first.value
        await second.value
        #expect(!store.callPrompts.isQuiet(at: now))
        #expect(await server.requests.filter { $0 == "DELETE /v1/calls/quiet" }.count == 1)
    }

    private func rules(_ store: Store, at now: Date) throws -> CallRules {
        let profile = try #require(store.profile)
        var result = CallPlanner.rules(profile: profile, events: store.events, now: now, timing: CallTiming(), currentPlace: nil)
        store.addCallPrompts(to: &result, now: now)
        return result
    }

    @Test func closingTheNoticePersistsWithoutPermissionAndIsScopedToOneAccount() async throws {
        let store = try #require(SampleData.store(scene: .usual))
        await store.load()
        let now = store.sources.now()
        let id = try #require(store.profile?.userId)
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let first = CallPrompts(owner: id, defaults: defaults)
        #expect(!first.needsNotice(store.profile))
        store.profile?.ringForCalls = true
        #expect(first.needsNotice(store.profile))
        #expect(try rules(store, at: now).ladder == nil)
        first.choose(nil)
        let next = CallPrompts(owner: id, defaults: defaults)
        #expect(next.deviceId == first.deviceId)
        #expect(!next.needsNotice(store.profile))
        #expect(next.intensity == nil)
        next.choose(.gentle)
        #expect(CallPrompts(owner: id, defaults: defaults).intensity == .gentle)
        let other = CallPrompts(owner: UUID(), defaults: defaults)
        #expect(other.needsNotice(store.profile))
        #expect(other.deviceId != next.deviceId)
        store.callPrompts.choose(.normal)
        store.profile?.onboardedAt = nil
        #expect(try rules(store, at: now).ladder == nil)
    }

    @Test func choosingIntensitySharesOnlyScheduleFieldsAndQuietExpiresAtLocalMidnight() async throws {
        let store = try #require(SampleData.store(scene: .short))
        await store.load()
        store.profile?.ringForCalls = true
        let now = store.sources.now()
        store.callPrompts.setQuiet(true, at: now)
        let without = try rules(store, at: now)
        #expect(without.ladder == nil && without.avoidCalls.first?.start == now)
        store.callPrompts.choose(.normal)
        store.lifeBlocks = [LifeBlock(kind: .other, blocksCalls: false, schedule: .event(.init(direction: .before, minutes: 35)))]
        let value = try rules(store, at: now)
        let ladder = try #require(value.ladder)
        #expect(ladder.quietDate == Timestamp.day(now))
        #expect(ladder.beforeEventDeviceId == store.callPrompts.deviceId)
        #expect(ladder.intensity == .normal)
        let busy = try #require(value.busy.first)
        #expect(busy.prepareAt == busy.start.addingTimeInterval(-2100))
        #expect(busy.coveredInMorning == nil)
        let plan = try #require(ladder.plan)
        let piece = try #require(store.nowCard.piece)
        #expect(plan.date == Timestamp.planDay(now))
        #expect(plan.blocks.first?.actionId == piece.actionId)
        #expect(plan.blocks.first?.start == Int64(piece.start))
        let json = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(ladder)) as? [String: Any])
        #expect(Set(json.keys) == ["intensity", "beforeEventDeviceId", "quietDate", "plan"])
        let payload = try #require(json["plan"] as? [String: Any])
        #expect(Set(payload.keys) == ["date", "blocks", "outlooks"])
        let blocks = try #require(payload["blocks"] as? [[String: Any]])
        #expect(blocks.allSatisfy { Set($0.keys).isSubset(of: ["actionId", "taskId", "start", "mustToday", "agreed", "milestone"]) })
        let outlooks = try #require(payload["outlooks"] as? [[String: Any]])
        #expect(!outlooks.isEmpty)
        #expect(outlooks.allSatisfy { Set($0.keys) == ["taskId", "todayMinutes", "dueAt", "outlook"] })
        let tomorrow = try #require(Calendar.current.dateInterval(of: .day, for: now)?.end)
        #expect(try rules(store, at: tomorrow).ladder?.quietDate == nil)
        store.callPrompts.choose(.proactive)
        #expect(try rules(store, at: now).ladder?.intensity == .proactive)
        store.profile?.ringForCalls = false
        #expect(try rules(store, at: now).ladder == nil)
        #expect(try rules(store, at: now).busy.allSatisfy { $0.prepareAt == nil })
    }

    @Test func joinsOnlyTheActionsOwnMilestoneAndCountsSplitMinutesOncePerPiece() async throws {
        let store = try #require(SampleData.store(scene: .usual))
        await store.load()
        var day = try #require(store.plan)
        var piece = try #require(day.decision?.blocks.first)
        var task = try #require(store.task(piece.taskId))
        let goal = TaskNode(id: UUID(), title: "まとめる", isAction: false, position: 0)
        task.nodes = [goal, TaskNode(id: piece.actionId, parentId: goal.id, title: "書く", isAction: true, position: 0)]
        piece.reasons = [.init(kind: .mustToday)]
        piece.agreed = true
        var later = piece
        later.start = piece.end + 60_000
        later.end = later.start + 600_000
        day.decision = DayDecision(blocks: [later, piece], outlooks: [
            .init(taskId: task.id, dueAt: later.end + 60_000, outlook: .tight)
        ], milestones: [
            .init(taskId: task.id, goalId: UUID(), plannedDay: nil, latestDay: day.date, slackDays: 3),
            .init(taskId: task.id, goalId: goal.id, plannedDay: nil, latestDay: day.date, slackDays: 1)
        ])
        let plan = CallLadder.Plan(day, tasks: [task], excluding: [])
        #expect(plan.blocks.count == 1)
        #expect(plan.blocks.first?.start == Int64(piece.start))
        #expect(plan.blocks.first?.agreed == true)
        #expect(plan.blocks.first?.mustToday == true)
        #expect(plan.blocks.first?.milestone?.slackDays == 1)
        #expect(plan.outlooks.first?.todayMinutes == piece.minutes + 10)
        #expect(CallLadder.Plan(day, tasks: [task], excluding: [piece.actionId]).blocks.isEmpty)
        task.setAction(piece.actionId, done: true)
        #expect(CallLadder.Plan(day, tasks: [task], excluding: []).blocks.isEmpty)
    }

    @Test func planRefreshReschedulesOnlyWhenTheUserHasOptedIn() async throws {
        let server = SampleServer(now: SampleScene.usual.now(), scene: .usual)
        let store = try #require(SampleData.store(server: server, scene: .usual))
        await store.load()
        store.profile?.ringForCalls = true
        let path = "PUT /v1/calls/schedule"
        let initial = await server.requests.filter { $0 == path }.count
        #expect(await store.refreshPlan())
        #expect(await server.requests.filter { $0 == path }.count == initial)
        store.callPrompts.choose(.gentle)
        #expect(await store.refreshPlan())
        #expect(await server.requests.filter { $0 == path }.count == initial + 1)
        store.callPrompts.choose(nil)
        #expect(await store.refreshPlan())
        #expect(await server.requests.filter { $0 == path }.count == initial + 1)
    }
}

@MainActor
extension TaskListingTests {
    @Test(arguments: [false, true])
    func resumingCallsDeletesQuietOnceAndKeepsTheDayQuietOnFailure(offline: Bool) async throws {
        let server = SampleServer(demo: .prompts)
        let store = try #require(SampleData.store(server: server))
        await store.load()
        if offline { await server.disconnect() }
        let now = store.sources.now()
        store.callPrompts.setQuiet(true, at: now)
        let view = VStack {
            QuietTodayButton()
            CallSyncFailure()
        }.environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 320)
        defer { window.isHidden = true }
        func button(_ label: String) -> NSObject? {
            accessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        let resume = "今日は電話を再開"
        try #require(button(resume)?.accessibilityActivate() == true)
        let retry = "電話を再開できませんでした。もう一度試す"
        try await waitUntil { button("今日は電話しないで") != nil || button(retry) != nil }
        let requests = await server.requests
        #expect(requests.filter { $0 == "DELETE /v1/calls/quiet" }.count == 1)
        #expect(store.callPrompts.isQuiet(at: now) == offline)
        #expect((button(resume) != nil) == offline)
        #expect((button(retry) != nil) == offline)
        if offline {
            try #require(button(retry)?.accessibilityActivate() == true)
            try await waitUntil { button(retry) != nil }
            #expect(await server.requests.filter { $0 == "DELETE /v1/calls/quiet" }.count == 2)
            #expect(store.callPrompts.isQuiet(at: now))
        }
    }
}
