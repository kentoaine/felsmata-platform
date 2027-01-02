import Foundation
import Testing
@testable import FELSMATA

struct MorningProposalTests {
    @Test func readsMillisecondsAndProtectsFixedAndStartedWork() throws {
        let now = try #require(Timestamp.parse("2026-01-01T18:59:00Z"))
        let id = UUID()
        func row(fixed: Bool) -> MorningProposal.Work {
            let start = now.addingTimeInterval(60).timeIntervalSince1970 * 1000
            return .init(id: "slot", taskId: id, actionId: UUID(), start: start, end: start + 900_000, fixed: fixed)
        }
        let work = row(fixed: false)
        #expect(work.minutes == 15)
        #expect(work.movable(at: now))
        #expect(!work.movable(at: work.from))
        #expect(!row(fixed: true).movable(at: now))
        #expect(Timestamp.planDay(now) == "2026-01-01")
        #expect(Timestamp.planDay(work.from) == "2026-01-02")
    }

    @Test func adjustmentAndWithdrawalHaveSeparateWireShapes() throws {
        let v = MorningProposal.Version(proposalId: UUID(), version: 2, inputVersion: String(repeating: "a", count: 64))
        let operation = UUID()
        let request = MorningProposal.Request(operationId: operation, expected: v, day: .init(now: .now, events: []),
                                              change: .init(kind: .shorten, slotId: "slot", minutes: 15))
        let data = try APIClient.encoder.encode(request)
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(Set(body.keys) == ["operationId", "expected", "day", "change"])
        #expect((body["change"] as? [String: Any])?["minutes"] as? Int == 15)
        let withdrawal = MorningProposal.Request(operationId: UUID(), expected: v, date: "2026-01-01")
        let encoded = try APIClient.encoder.encode(withdrawal)
        let fields = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(Set(fields.keys) == ["operationId", "expected", "date"])
    }

    @Test func withdrawingOneActionLeavesAnotherAvailable() {
        let task = UUID(), action = UUID()
        var mute = MorningMute(date: "2026-01-01", actions: [action])
        #expect(mute.contains(task, action))
        #expect(!mute.contains(task, UUID()))
        mute.all = true
        #expect(mute.contains(task, nil))
    }
}

private actor MorningServer {
    let approved: MorningProposal
    var delivered = false
    var attempts: [String] = []

    init(_ approved: MorningProposal) { self.approved = approved }

    func respond(_ request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let withdrawing = request.url?.lastPathComponent == "withdraw"
        if withdrawing {
            let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
            attempts.append(body?["operationId"] as? String ?? "")
            if attempts.count == 1 { throw URLError(.notConnectedToInternet) }
            delivered = true
        }
        let current = delivered ? MorningProposal(proposalId: approved.proposalId, version: 2,
            inputVersion: approved.inputVersion, date: approved.date, timeZone: approved.timeZone,
            state: .withdrawn, slots: [], approvedSlots: [], remainingMinutes: 15, withdrawn: [], withdrawnTasks: []) : approved
        let data = withdrawing ? try JSONEncoder().encode(current) : try JSONEncoder().encode(MorningProposal.Current(current: current))
        let url = try #require(request.url)
        return (data, try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)))
    }
}

@MainActor
struct MorningDeliveryTests {
    @Test func approvalRefreshesHomeAndRemindersAndWithdrawalSurvivesRestart() async throws {
        let base = try #require(SampleData.store())
        await base.load()
        let owner = try #require(base.profile?.userId)
        defer { UserDefaults.standard.removeObject(forKey: MorningMute.key(owner)) }
        let now = try #require(Timestamp.parse("2026-01-01T00:00:00Z"))
        var sources = base.sources
        sources.now = { now }
        let action = TaskNode(id: UUID(), title: "作業", isAction: true, position: 0)
        let task = TaskDTO(id: UUID(), title: "予定", goal: "", load: "normal", status: "open",
                           source: "manual", createdAt: now, fmTaskNodes: [action])
        let old = now.timeIntervalSince1970 * 1000 + 60_000
        let work = MorningProposal.Work(id: "slot", taskId: task.id, actionId: action.id,
                                         start: old + 3600_000, end: old + 4500_000, fixed: false)
        let proposal = MorningProposal(proposalId: UUID(), version: 1, inputVersion: String(repeating: "a", count: 64),
            date: Timestamp.planDay(now), timeZone: "Asia/Tokyo", state: .approved, slots: [work],
            approvedSlots: [work], remainingMinutes: 15, withdrawn: [], withdrawnTasks: [])
        let server = MorningServer(proposal)
        let api = APIClient(baseURL: base.api.baseURL, accessToken: { "sample" }, transport: { try await server.respond($0) })
        func open() -> Store {
            let store = Store(api: api, database: base.database, sources: sources, morningTimeline: MorningTimelineModel(enabled: true))
            store.profile = base.profile
            store.plan = DayPlanDTO(date: proposal.date, level: "steady", blocks: [
                PlanBlock(kind: "focus", start: old, end: old + 1800_000, taskId: task.id, stepId: action.id, title: action.title)
            ], events: [], windDownAt: now, bedtimeAt: now, sleepDebtMinutes: 0)
            store.apply(TasksResponse(categories: [], tasks: [task]), now: now)
            return store
        }
        let store = open()
        await store.morningTimeline.load(store)
        #expect(store.timeline.filter { $0.kind == .task }.map(\.span) == [work.from..<work.until])
        let reminders = FocusReminders.reminders(plan: store.reminderPlan(at: now), tasks: [task], now: now)
        #expect(reminders.map(\.at) == [work.from])
        #expect(reminders.first?.start.minutes == 15)
        await store.morningTimeline.send(.withdraw, store: store)
        let restarted = open()
        await restarted.morningTimeline.load(restarted)
        #expect(restarted.morningTimeline.withdrawalPending)
        let mute = MorningMute.read(owner, at: now)
        #expect(mute.contains(task.id, action.id))
        #expect(!mute.contains(UUID(), UUID()))
        #expect(MorningMute.read(UUID(), at: now).withdrawal == nil)
        #expect(MorningMute.read(owner, at: now.addingTimeInterval(86400)).withdrawal == nil)
        await restarted.morningTimeline.retry(restarted)
        let attempts = await server.attempts
        #expect(attempts.count == 2 && Set(attempts).count == 1)
        #expect(!restarted.morningTimeline.withdrawalPending)
        #expect(MorningMute.read(owner, at: now).withdrawal == nil)
        #expect(MorningMute.read(owner, at: now).contains(task.id, action.id))
    }

    @Test func unavailableServerAndChangingIdentityOrDay() async throws {
        let base = try #require(SampleData.store())
        await base.load()
        var sources = base.sources
        var instant = try #require(Timestamp.parse("2026-01-01T18:59:59Z"))
        sources.now = { instant }
        let api = APIClient(baseURL: base.api.baseURL, accessToken: { "sample" },
                            transport: { _ in throw APIClient.Failure.server(status: 404, code: "") })
        let store = Store(api: api, database: base.database, sources: sources)
        store.profile = base.profile
        let model = store.morningTimeline
        await model.load(store)
        #expect(model.unavailable && model.message == nil && model.valid(store))
        instant = instant.addingTimeInterval(1)
        #expect(!model.valid(store))
        await model.load(store)
        store.profile?.userId = UUID()
        #expect(!model.valid(store))
    }
}

@MainActor
struct ApprovedMorningPlanTests {
    private let owner = UUID()
    private final class Resources {}
    private let action: TaskNode
    private let taskID: UUID

    init() throws {
        let id = try #require(UUID(uuidString: "10000000-0000-4000-8000-000000000001"))
        action = TaskNode(id: id, title: "確定した工程", isAction: true, position: 0)
        taskID = try #require(UUID(uuidString: "20000000-0000-4000-8000-000000000002"))
    }

    private func fixture(at now: Date, automatic: [PlanBlock], extra: [TaskDTO] = []) throws -> Store {
        let sample = try #require(SampleData.store())
        var sources = sample.sources
        sources.now = { now }
        let store = Store(api: sample.api, database: sample.database, sources: sources,
                          morningTimeline: MorningTimelineModel(enabled: true))
        store.profile = ProfileDTO(userId: owner, displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 420, metricSources: MetricSources(), onboardedAt: Timestamp.format(now))
        let task = TaskDTO(id: taskID, title: "作業", goal: "", load: "normal", status: "open",
                           source: "manual", createdAt: now, fmTaskNodes: [action])
        let start = try #require(Timestamp.parse("2026-01-01T10:30:00+09:00")).timeIntervalSince1970 * 1000
        let slot = MorningProposal.Work(id: "slot", taskId: taskID, actionId: action.id, start: start,
                                        end: start + 25 * 60_000, fixed: false)
        MorningMute(date: Timestamp.planDay(now), approved: [slot]).save(owner)
        var plan = DayPlanDTO(date: Timestamp.planDay(now), level: "steady", blocks: automatic, events: [],
                              windDownAt: now.addingTimeInterval(36_000), bedtimeAt: now.addingTimeInterval(40_000),
                              sleepDebtMinutes: 0)
        plan.decision = DayDecision(legacy: plan)
        store.plan = plan
        store.apply(TasksResponse(categories: [], tasks: [task] + extra), now: now)
        return store
    }

    @Test func missedApprovalOffersRecalculationWithoutPublishingNewTime() throws {
        defer { UserDefaults.standard.removeObject(forKey: MorningMute.key(owner)) }
        let now = try #require(Timestamp.parse("2026-01-01T13:00:00+09:00"))
        let start = now.timeIntervalSince1970 * 1000
        let later = PlanBlock(kind: "focus", start: start, end: start + 1500_000,
                              taskId: taskID, stepId: action.id, title: action.title)
        let store = try fixture(at: now, automatic: [later])
        #expect(store.resolvedCard == .missedApproval)
        #expect(store.morningDisplay(at: now).missed)
        #expect(store.reminderPlan(at: now)?.blocks.contains(later) == false)
        #expect(FocusReminders.reminders(plan: store.reminderPlan(at: now), tasks: store.taskRows, now: now).isEmpty)
        store.replies.setPaused(true, taskID: taskID, at: now)
        store.rebuild(now: now)
        #expect(!store.morningDisplay(at: now).missed)
        #expect(!store.timeline.contains { $0.kind == .task })
    }

    @Test func approvalPreservesTheOrdinaryStartCallUntilWithdrawal() throws {
        defer { UserDefaults.standard.removeObject(forKey: MorningMute.key(owner)) }
        let now = try #require(Timestamp.parse("2026-01-01T09:00:00+09:00"))
        let start = try #require(Timestamp.parse("2026-01-01T10:30:00+09:00")).timeIntervalSince1970 * 1000
        let due = try #require(Timestamp.parse("2026-01-01T17:00:00+09:00")).timeIntervalSince1970 * 1000
        let block = PlanBlock(kind: "focus", start: start, end: start + 25 * 60_000,
                              taskId: taskID, stepId: action.id, title: action.title)
        let store = try fixture(at: now, automatic: [block])
        store.plan?.decision?.blocks[0].reasons = [.init(kind: .mustToday)]
        store.plan?.decision?.outlooks = [.init(taskId: taskID, dueAt: due, outlook: .tight)]
        func callPlan() throws -> CallLadder.Plan {
            let day = try #require(store.startCallPlan(at: now))
            return CallLadder.Plan(day, tasks: store.tasks, excluding: [])
        }
        var approved = MorningMute.read(owner, at: now)
        MorningMute(date: approved.date).save(owner)
        let automatic = try callPlan()
        approved.save(owner)
        let confirmed = try callPlan()
        #expect(confirmed == automatic)
        // サーバーの placeNudges がこの送信内容で 10:45 に1件だけ配置する。
        let url = try #require(Bundle(for: Resources.self).url(forResource: "morning-start", withExtension: "json"))
        let expected = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? NSDictionary)
        let actual = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(confirmed)) as? NSDictionary)
        #expect(actual == expected)
        approved.actions.insert(action.id)
        approved.save(owner)
        #expect(try callPlan().blocks.isEmpty)
    }

    @Test func movedAndShortenedSlotKeepsItsDeadlineAndUsesTheApprovedTime() throws {
        defer { UserDefaults.standard.removeObject(forKey: MorningMute.key(owner)) }
        let now = try #require(Timestamp.parse("2026-01-01T09:00:00+09:00"))
        let start = now.addingTimeInterval(3600).timeIntervalSince1970 * 1000
        let due = now.addingTimeInterval(8 * 3600).timeIntervalSince1970 * 1000
        let block = PlanBlock(kind: "focus", start: start, end: start + 45 * 60_000,
                              taskId: taskID, stepId: action.id, title: action.title)
        let store = try fixture(at: now, automatic: [block])
        store.plan?.decision?.blocks[0].reasons = [.init(kind: .mustToday)]
        store.plan?.decision?.outlooks = [.init(taskId: taskID, dueAt: due, outlook: .tight)]
        let day = try #require(store.startCallPlan(at: now))
        let calls = CallLadder.Plan(day, tasks: store.tasks, excluding: [])
        #expect(calls.blocks.map(\.start) == [Int64(start) + 30 * 60_000])
        #expect(calls.blocks.first?.mustToday == true)
        #expect(calls.blocks.first?.agreed == false)
        #expect(calls.outlooks.first?.dueAt == Int64(due))
        #expect(calls.outlooks.first?.todayMinutes == 25)
    }

    @Test func separatelyAgreedCallSurvivesOverlapUntilItsOwnWithdrawal() throws {
        defer { UserDefaults.standard.removeObject(forKey: MorningMute.key(owner)) }
        let now = try #require(Timestamp.parse("2026-01-01T09:10:00+09:00"))
        let other = TaskNode(id: UUID(), title: "別の工程", isAction: true, position: 0)
        let at = now.addingTimeInterval(3600)
        let extra = TaskDTO(id: UUID(), title: "別の約束", goal: "", plannedAt: at, load: "normal",
                            status: "open", source: "manual", createdAt: now, fmTaskNodes: [other])
        let start = at.timeIntervalSince1970 * 1000
        let block = PlanBlock(kind: "focus", start: start, end: start + 1500_000,
                              taskId: extra.id, stepId: other.id, title: other.title)
        let store = try fixture(at: now, automatic: [block], extra: [extra])
        store.plan?.decision?.blocks[0].agreed = true
        func agreedCall() throws -> CallLadder.Block? {
            let plan = try #require(store.startCallPlan(at: now))
            return CallLadder.Plan(plan, tasks: store.tasks, excluding: []).blocks.first { $0.actionId == other.id }
        }
        #expect(store.currentPlan(at: now)?.decision?.blocks.contains { $0.actionId == other.id } == false)
        let agreed = try #require(try agreedCall())
        #expect(agreed.agreed && agreed.start == Int64(start))
        var state = MorningMute.read(owner, at: now)
        state.actions.insert(action.id)
        state.save(owner)
        #expect(try agreedCall() == agreed)
        state.actions.insert(other.id)
        state.save(owner)
        #expect(try agreedCall() == nil)
    }

    @Test func addedWorkCannotOverlapApprovalButCanStartAtItsEnd() throws {
        defer { UserDefaults.standard.removeObject(forKey: MorningMute.key(owner)) }
        let now = try #require(Timestamp.parse("2026-01-01T09:10:00+09:00"))
        let other = TaskNode(id: UUID(), title: "追加した工程", isAction: true, position: 0)
        let extra = TaskDTO(id: UUID(), title: "追加", goal: "", load: "normal", status: "open",
                            source: "manual", createdAt: now, fmTaskNodes: [other])
        let start = now.addingTimeInterval(3600).timeIntervalSince1970 * 1000
        let overlap = PlanBlock(kind: "focus", start: start, end: start + 1500_000,
                                taskId: extra.id, stepId: other.id, title: other.title)
        let store = try fixture(at: now, automatic: [overlap], extra: [extra])
        #expect(store.morningDisplay(at: now).overlap)
        #expect(store.timeline.compactMap { $0.target?.nodeID } == [action.id])
        #expect(store.resolvedCard.piece?.actionId == action.id)
        let plan = try #require(store.reminderPlan(at: now))
        #expect(plan.decision?.blocks.map(\.actionId) == [action.id])
        #expect(FocusReminders.reminders(plan: plan, tasks: store.taskRows, now: now).map(\.taskID) == [taskID])
        let end = try #require(plan.blocks.first?.end)
        var adjacent = overlap
        adjacent.start = end
        adjacent.end = end + 1500_000
        let next = try fixture(at: now, automatic: [adjacent], extra: [extra])
        #expect(!next.morningDisplay(at: now).overlap)
        #expect(next.reminderPlan(at: now)?.blocks.contains(adjacent) == true)
    }
}
