import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct CallLadderTests {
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
