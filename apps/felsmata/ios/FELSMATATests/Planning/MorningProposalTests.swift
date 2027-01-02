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
