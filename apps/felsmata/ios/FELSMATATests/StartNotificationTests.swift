import Foundation
import Testing
import UserNotifications
@testable import FELSMATA

private actor PromptTransport {
    let server: SampleServer
    private(set) var declines: [Data] = []
    private(set) var schedules: [Data] = []

    init(server: SampleServer) { self.server = server }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path
        if path == "/v1/calls/schedule" { schedules.append(try #require(request.httpBody)) }
        if path == "/v1/calls/not-started" {
            declines.append(try #require(request.httpBody))
            let url = try #require(request.url)
            let reply = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (Data(#"{"next":"keep"}"#.utf8), reply)
        }
        return try await server.respond(to: request)
    }
}

@MainActor
struct StartNotificationTests {
    private func sample() async throws -> (Store, PromptTransport, FocusReminders.Reminder) {
        let server = SampleServer(now: SampleScene.firstPlan.now(), scene: .firstPlan)
        let transport = PromptTransport(server: server)
        let sample = try #require(SampleData.store(server: server, scene: .firstPlan))
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { try await transport.respond(to: $0) })
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        store.profile?.ringForCalls = true
        store.callPrompts.choose(.normal)
        #expect(await store.scheduleCalls(now: store.sources.now()))
        let reminders = FocusReminders.reminders(plan: store.plan, tasks: store.taskRows, now: store.sources.now())
        return (store, transport, try #require(reminders.first { $0.start.nodeID == store.nowCard.piece?.actionId }))
    }

    @Test func movingAndRemovingActionsReplacesOnlyTheOldReservations() async throws {
        let (store, _, reminder) = try await sample()
        let now = store.sources.now()
        let taskID = reminder.taskID
        let ids = try #require(store.task(taskID)?.actions.filter { !$0.done }.map(\.id))
        let second = try #require(ids.first { $0 != reminder.start.nodeID })
        var day = try #require(store.plan)
        let first = try #require(day.blocks.first { $0.stepId == reminder.start.nodeID })
        var other = first
        other.stepId = second
        other.start = first.end + 300_000
        other.end = other.start + 600_000
        day.blocks = [first, other, other]
        let before = FocusReminders.reminders(plan: day, tasks: store.taskRows, now: now).filter { $0.taskID == taskID }
        #expect(before.count == 2)
        let owner = UUID()
        let pending = before.map { FocusReminders.request(for: $0, now: now, owner: owner) }
        #expect(Set(pending.map(\.identifier)).count == 2)
        other.start += 3_600_000
        other.end += 3_600_000
        day.blocks = [other]
        let after = FocusReminders.reminders(plan: day, tasks: store.taskRows, now: now).filter { $0.taskID == taskID }
        let replacement = FocusReminders.request(for: try #require(after.first), now: now, owner: owner)
        #expect(replacement.identifier == pending.last?.identifier)
        #expect((replacement.trigger as? UNTimeIntervalNotificationTrigger)?.timeInterval == other.startDate.timeIntervalSince(now))
        let old = FocusReminders.obsolete(pending, replacingWith: after, retaining: [], owner: owner)
        let obsoleteID = try #require(pending.first?.identifier)
        #expect(old == [obsoleteID])
        #expect(FocusReminders.obsolete(pending, replacingWith: [], retaining: [taskID], owner: owner).isEmpty)
        #expect(FocusReminders.obsolete(pending, replacingWith: [], retaining: [taskID], owner: UUID()).count == 2)
    }

    @Test func startBeginsTheTimerAndReportsOnlyThatNodeOnce() async throws {
        let (store, transport, first) = try await sample()
        let request = FocusReminders.request(for: first)
        let intent = try #require(FocusReminders.intent(for: request, action: FocusReminders.startAction, owner: nil))
        await store.respondToReminder(intent)
        await store.respondToReminder(intent)
        #expect(store.focus?.nodeID == first.start.nodeID)
        #expect(store.focusTracker.session?.phase == .working)
        await store.focusTracker.flush()?.value
        let entries = await transport.server.recordings
        #expect(entries.count == 1)
        #expect(entries.first?.nodeId == first.start.nodeID)
        #expect(entries.first?.taskId == first.taskID)
        #expect(await transport.declines.isEmpty)
        store.handleFocus(.stop)
        await store.focusTracker.flush()?.value
    }

    @Test func declineTellsTheSchedulerAndRemovesTheActionFromTheNextPlan() async throws {
        let (store, transport, first) = try await sample()
        let id = try #require(first.start.nodeID)
        let request = FocusReminders.request(for: first)
        let intent = try #require(FocusReminders.intent(for: request, action: FocusReminders.declineAction, owner: nil))
        await store.respondToReminder(intent)
        #expect(store.focus == nil)
        let sent = await transport.declines
        let body = try JSONDecoder().decode([String: UUID].self, from: #require(sent.first))
        #expect(sent.count == 1 && body == ["actionId": id])
        #expect(await transport.server.recordings.isEmpty)
        #expect(!store.maySuggest(first.start, at: store.sources.now()))
        let schedules = try await transport.schedules.compactMap { data -> [UUID]? in
            struct Schedule: Decodable {
                struct Ladder: Decodable {
                    struct Plan: Decodable {
                        struct Block: Decodable { let actionId: UUID }
                        let blocks: [Block]
                    }
                    let plan: Plan
                }
                let ladder: Ladder?
            }
            return try JSONDecoder().decode(Schedule.self, from: data).ladder?.plan.blocks.map(\.actionId)
        }
        #expect(schedules.first?.contains(id) == true)
        #expect(schedules.last?.contains(id) == false)
        await store.respondToReminder(intent)
        #expect(await transport.declines.count == 1)
    }

    @Test func aClosedOrForeignNotificationDoesNotStartWorkOrExposePrivateText() async throws {
        let (_, _, first) = try await sample()
        var message = first
        message.title = "心拍を確認"
        message.body = "余力の記録"
        let owner = UUID()
        let request = FocusReminders.request(for: message, owner: owner)
        #expect(!request.content.title.contains("心拍") && !request.content.body.contains("余力"))
        #expect(FocusReminders.intent(for: request, action: UNNotificationDismissActionIdentifier, owner: owner) == nil)
        #expect(FocusReminders.intent(for: request, action: "unknown", owner: owner) == nil)
        #expect(FocusReminders.intent(for: request, action: FocusReminders.startAction, owner: UUID()) == nil)
        #expect(FocusReminders.intent(for: request, action: UNNotificationDefaultActionIdentifier, owner: owner) == .start(first.start))
    }
}
