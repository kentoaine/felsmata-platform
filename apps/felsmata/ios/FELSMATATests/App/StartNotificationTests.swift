import Foundation
import Testing
import UserNotifications
import XCTest
@testable import FELSMATA

private actor PromptTransport {
    let server: SampleServer
    private(set) var declines: [Data] = []
    private(set) var reactions: [Reaction] = []
    private(set) var schedules: [Data] = []
    private(set) var paths: [String] = []
    private var next = "keep"
    private var dropNextResponse = false
    private var scheduleArrival: XCTestExpectation?
    private var offline = false

    init(server: SampleServer) { self.server = server }

    func reply(with next: String) { self.next = next }
    func loseDeclineResponse() { dropNextResponse = true }

    func watchSchedule(offline: Bool = false) -> XCTestExpectation {
        self.offline = offline
        let arrival = XCTestExpectation(description: "通話を避ける時間を更新する")
        scheduleArrival = arrival
        return arrival
    }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path
        if let path { paths.append(path) }
        if path == "/v1/recommendations/reactions" {
            reactions.append(try APIClient.decoder.decode(Reaction.self, from: #require(request.httpBody)))
        }
        if path == "/v1/calls/schedule" {
            schedules.append(try #require(request.httpBody))
            scheduleArrival?.fulfill()
            scheduleArrival = nil
            if offline { throw APIClient.Failure.offline }
        }
        if path == "/v1/calls/not-started" {
            declines.append(try #require(request.httpBody))
            if dropNextResponse {
                dropNextResponse = false
                throw APIClient.Failure.offline
            }
            let url = try #require(request.url)
            let reply = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (try JSONEncoder().encode(["next": next]), reply)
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

    private struct SentRules: Decodable {
        struct Span: Decodable { let start, end: Date }
        let avoidCalls: [Span]?
        struct Ladder: Decodable { let intensity: CallIntensity }
        let ladder: Ladder?
    }

    @Test(arguments: [true, false])
    func focusTransitionsUpdateTheQuietWindowEvenWithoutShortCalls(sharing: Bool) async throws {
        let (store, transport, reminder) = try await sample()
        if !sharing { store.callPrompts.choose(nil) }
        let target = try #require(store.focusTarget(from: reminder.start))
        let start = store.sources.now()
        func at(_ minutes: Int) -> Date { start.addingTimeInterval(Double(minutes * 60)) }
        func check(_ event: FocusSessionLog.Event?, minute: Int, until: Int?) async throws {
            let arrival = await transport.watchSchedule()
            if let event {
                store.handleFocus(event, at: at(minute))
            } else {
                store.startFocus(on: target.taskID, nodeID: target.nodeID, chosenMinutes: 25, now: start)
            }
            try #require(await XCTWaiter.fulfillment(of: [arrival], timeout: 2) == .completed)
            let rules = try APIClient.decoder.decode(SentRules.self, from: #require(await transport.schedules.last))
            #expect(rules.ladder?.intensity == (sharing ? .normal : nil))
            if let until {
                let span = try #require(rules.avoidCalls?.first)
                #expect(abs(span.start.timeIntervalSince(at(minute))) < 1)
                #expect(abs(span.end.timeIntervalSince(at(until))) < 1)
            } else {
                #expect(rules.avoidCalls == nil)
            }
        }
        try await check(nil, minute: 0, until: 25)
        try await check(.pause, minute: 5, until: 35)
        try await check(.resume, minute: 8, until: 28)
        try await check(.tick, minute: 28, until: 58)
        try await check(.takeBreak, minute: 29, until: 34)
        try await check(.tick, minute: 34, until: 64)
        try await check(.continueFocus, minute: 35, until: 60)
        try await check(.stop, minute: 38, until: nil)
    }

    @Test func pausingCannotRenewItselfWhenThePlanRefreshes() async throws {
        let (store, transport, reminder) = try await sample()
        let start = store.sources.now()
        store.startFocus(from: reminder.start, now: start)
        let paused = await transport.watchSchedule()
        store.handleFocus(.pause, at: start.addingTimeInterval(60))
        let later = start.addingTimeInterval(20 * 60)
        let action = try #require(store.focus)
        let sent = await XCTWaiter.fulfillment(of: [paused], timeout: 2)
        #expect(sent == .completed)
        let block = LifeBlock(kind: .other, schedule: .once(start: later.addingTimeInterval(1800), end: later.addingTimeInterval(2400)))
        store.lifeBlocks = [block]
        #expect(await store.scheduleCalls(now: later))
        var rules = try APIClient.decoder.decode(SentRules.self, from: #require(await transport.schedules.last))
        #expect(rules.avoidCalls?.count == 2)
        let end = try #require(rules.avoidCalls?.first?.end)
        #expect(abs(end.timeIntervalSince(start) - 31 * 60) < 1)
        #expect(await store.scheduleCalls(now: start.addingTimeInterval(32 * 60)))
        rules = try APIClient.decoder.decode(SentRules.self, from: #require(await transport.schedules.last))
        #expect(rules.avoidCalls?.count == 1)
        #expect(store.focus == action)
        store.handleFocus(.stop)
    }

    @Test func retryingOfflineFocusSendsTheCurrentWindowAndClearsTheWarning() async throws {
        let (store, transport, first) = try await sample()
        let blocked = await transport.watchSchedule(offline: true)
        store.startFocus(from: first.start, now: store.sources.now())
        try #require(await XCTWaiter.fulfillment(of: [blocked], timeout: 2) == .completed)
        let failed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in store.callPrompts.syncFailed }, object: nil)
        try #require(await XCTWaiter.fulfillment(of: [failed], timeout: 2) == .completed)
        let retry = await transport.watchSchedule()
        try #require(await XCTWaiter.fulfillment(of: [retry], timeout: 6) == .completed)
        let rules = try APIClient.decoder.decode(SentRules.self, from: #require(await transport.schedules.last))
        #expect(rules.avoidCalls?.count == 1)
        let restored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !store.callPrompts.syncFailed }, object: nil)
        #expect(await XCTWaiter.fulfillment(of: [restored], timeout: 2) == .completed)
        store.handleFocus(.stop)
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
        let retained = Set(FocusReminders.retainedSuggestions(pending, tasks: store.taskRows))
        #expect(retained == Set(before.map(\.start.key)))
        #expect(FocusReminders.obsolete(pending, replacingWith: [], retaining: retained, owner: owner).isEmpty)
        #expect(FocusReminders.obsolete(pending, replacingWith: [], retaining: retained, owner: UUID()).count == 2)
        var row = try #require(store.taskRows.first { $0.id == taskID })
        let index = try #require(row.fmTaskNodes?.firstIndex { $0.id == first.stepId })
        row.fmTaskNodes?[index].doneAt = now
        let remaining = Set(FocusReminders.retainedSuggestions(pending, tasks: [row]))
        #expect(remaining == [second])
        #expect(FocusReminders.obsolete(pending, replacingWith: [], retaining: remaining, owner: owner) == [obsoleteID])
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

    @Test func aStalePlanCannotRescheduleADeclinedActionDuringThePause() async throws {
        let (store, _, first) = try await sample()
        let now = store.sources.now()
        let id = try #require(first.start.nodeID)
        store.replies.decline(id, now: now)
        #expect(store.reminderPlan(at: now)?.blocks.contains { $0.stepId == id } == false)
        #expect(store.plan?.blocks.contains { $0.stepId == id } == true)
        let index = try #require(store.plan?.blocks.firstIndex { $0.stepId == id })
        let later = now.addingTimeInterval(DayReplies.replyDuration + 60)
        store.plan?.blocks[index].start = later.timeIntervalSince1970 * 1000
        store.plan?.blocks[index].end = later.addingTimeInterval(600).timeIntervalSince1970 * 1000
        #expect(store.reminderPlan(at: now)?.blocks.contains { $0.stepId == id } == true)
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

    @Test func retryingALostDeclineUsesTheSameActionAndSyncsOneReplacementPlan() async throws {
        let (store, transport, first) = try await sample()
        let count = await transport.schedules.count
        await transport.loseDeclineResponse()
        await store.respondToReminder(.decline(first.start))
        let sent = await transport.declines
        #expect(sent.count == 2 && sent.first == sent.last)
        #expect(await transport.schedules.count == count + 1)
        #expect(store.startPrompt?.target.nodeID == first.start.nodeID)
    }

    @Test(arguments: ["{}", #"{"next":null}"#, #"{"next":"unspecified"}"#])
    func noFollowUpForAnUnrecognizedReply(_ json: String) throws {
        let response = try APIClient.decoder.decode(NotStarted.Response.self, from: Data(json.utf8))
        #expect(response.next == .keep)
    }

    @Test func editingBusyTimeSendsOnlyTheRevisedPlanToTheScheduler() async throws {
        let (store, transport, _) = try await sample()
        let count = await transport.paths.count
        let now = store.sources.now()
        let block = LifeBlock(kind: .other, schedule: .once(start: now, end: now.addingTimeInterval(3600)))
        await (try store.saveLifeBlock(block)).value
        let updated = await transport.paths.dropFirst(count).filter { ["/v1/plan/today", "/v1/calls/schedule"].contains($0) }
        #expect(updated == ["/v1/plan/today", "/v1/calls/schedule"])
    }

    @Test(arguments: NotStarted.Reason.allCases)
    func declineStopsTheNudgeThenAsksOnceAndRoutesTheReply(reason: NotStarted.Reason) async throws {
        let (store, transport, first) = try await sample()
        let target = try #require(store.focusTarget(from: first.start))
        await store.respondToReminder(.decline(first.start))
        let prompt = try #require(store.startPrompt)
        #expect(prompt.target == target && prompt.step == .ask)
        let next: (String, StartPrompt.Step?) = switch reason {
        case .tooBig: ("split", .revise)
        case .wrongPlace: ("suggest_place", .place)
        case .unclear: ("rephrase", .rename)
        case .lowCapacity: ("redistribute", .redistribute)
        case .interrupted: ("keep", nil)
        }
        await transport.reply(with: next.0)
        await store.answerStartPrompt(prompt, reason: reason)
        await store.answerStartPrompt(prompt, reason: reason)
        #expect(store.startPrompt?.step == next.1)
        let paths = await transport.paths
        let start = try #require(paths.firstIndex(of: "/v1/calls/not-started"))
        let followUp = paths[start...].filter { ["/v1/calls/not-started", "/v1/calls/schedule", "/v1/plan/today"].contains($0) }
        let expected = ["/v1/calls/not-started", "/v1/plan/today", "/v1/calls/schedule", "/v1/calls/not-started"]
        #expect(followUp == expected + (reason == .lowCapacity ? ["/v1/plan/today", "/v1/calls/schedule"] : []))
        let body = try #require(await transport.declines.last)
        let fields = try JSONDecoder().decode([String: String].self, from: body)
        #expect(fields.count == 2 && fields["reason"] == reason.rawValue)
        #expect(fields["actionId"].flatMap(UUID.init(uuidString:)) == target.nodeID)
        store.replies.startPrompt = nil
        store.askAboutStart(target)
        #expect(store.startPrompt == nil)
    }

    @Test(arguments: [false, true], NotStarted.Reason.allCases)
    func cardAndReminderShareFiveReasonsAndOnlySendRepresentableReactions(reminder: Bool, reason: NotStarted.Reason) async throws {
        for sharing in [false, true] {
            let (store, transport, first) = try await sample()
            if !sharing { store.callPrompts.choose(nil) }
            let piece = try #require(store.nowCard.piece)
            if reminder { await store.respondToReminder(.decline(first.start)) } else { await store.declineNow(piece) }
            let prompt = try #require(store.startPrompt)
            #expect(prompt.target == piece.target && prompt.step == .ask)
            if reason == .wrongPlace && !sharing { await store.load() }
            let next: (String, StartPrompt.Step?) = switch reason {
            case .tooBig: ("split", .revise)
            case .wrongPlace: ("suggest_place", .place)
            case .unclear: ("rephrase", .rename)
            case .lowCapacity: ("redistribute", .redistribute)
            case .interrupted: ("keep", nil)
            }
            await transport.reply(with: next.0)
            await store.answerStartPrompt(prompt, reason: reason)
            await store.sendReactions()?.value
            #expect(store.startPrompt?.step == next.1)
            #expect(await transport.declines.count == (sharing ? 2 : 0))
            let reactions = await transport.reactions
            let sent = try #require(reactions.first)
            #expect(reactions.count == 1 && sent.kind == .notNow)
            #expect(sent.taskId == piece.taskId && sent.actionId == piece.actionId && sent.plannedMinutes == piece.minutes)
            #expect(sent.reason == (reason == .wrongPlace ? .wrongPlace : nil))
        }
    }

    @Test func anAnswerUsesTheServerDecisionAndNeverOffersACompletedAction() async throws {
        let (store, transport, first) = try await sample()
        let target = try #require(store.focusTarget(from: first.start))
        store.askAboutStart(target)
        let prompt = try #require(store.startPrompt)
        await transport.reply(with: "rephrase")
        await store.answerStartPrompt(prompt, reason: .tooBig)
        #expect(store.startPrompt?.step == .rename)
        let index = try #require(store.tasks.firstIndex { $0.id == target.taskID })
        store.tasks[index].setAction(target.nodeID, done: true)
        #expect(store.startPrompt == nil)
        store.tasks.remove(at: index)
        #expect(store.startPrompt == nil)
    }

    @Test func dismissingTheQuestionSendsNothingAndDoesNotRepeatAcrossLaunches() async throws {
        let (store, transport, first) = try await sample()
        let target = try #require(store.focusTarget(from: first.start))
        store.askAboutStart(target)
        let prompt = try #require(store.startPrompt)
        store.replies.startPrompt = nil
        await store.answerStartPrompt(prompt, reason: .interrupted)
        #expect(await transport.declines.isEmpty)
        let owner = UUID()
        let now = store.sources.now()
        DayReplies(owner: owner).askAboutStart(target, at: now)
        let restored = DayReplies(owner: owner)
        defer { restored.clear() }
        restored.askAboutStart(target, at: now)
        #expect(restored.startPrompt == nil)
        restored.askAboutStart(target, at: now.addingTimeInterval(86_400))
        #expect(restored.startPrompt?.target == target)
    }
}
