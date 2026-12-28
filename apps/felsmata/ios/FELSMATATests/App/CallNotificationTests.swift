import Foundation
import Testing
import UserNotifications
@testable import FELSMATA

private actor ScheduleLog {
    let server: SampleServer
    private(set) var schedules: [Data] = []
    private(set) var declines: [Data] = []
    private var declineStatus = 200

    init(server: SampleServer) { self.server = server }

    func answerDeclines(with status: Int) { declineStatus = status }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.url?.path == "/v1/calls/schedule", let body = request.httpBody { schedules.append(body) }
        if let url = request.url, url.path == "/v1/calls/not-started", let body = request.httpBody {
            declines.append(body)
            let reply = try #require(HTTPURLResponse(url: url, statusCode: declineStatus, httpVersion: nil, headerFields: nil))
            return (Data(#"{"next":"keep"}"#.utf8), reply)
        }
        return try await server.respond(to: request)
    }
}

/// 通知から通話に入る道と、電話を切っている人の開始時刻。
@MainActor
struct CallNotificationTests {
    private let tap = UNNotificationDefaultActionIdentifier

    private func planned() async throws -> (Store, FocusReminders.Reminder) {
        let store = try #require(SampleData.store(scene: .firstPlan))
        await store.load()
        let now = store.sources.now()
        let reminders = FocusReminders.reminders(plan: store.plan, tasks: store.taskRows, now: now)
        return (store, try #require(reminders.first { $0.start.nodeID == store.nowCard.piece?.actionId }))
    }

    private func body(_ input: CallStartInput) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(input)) as? [String: Any])
    }

    @Test(arguments: [CallKind.morning, .evening, .intake])
    func tappingTheNotificationOpensThatCall(kind: CallKind) throws {
        let payload = ["callKind": kind.rawValue]
        let alert = try #require(CallAlert(userInfo: payload, action: tap))
        #expect(alert.kind == kind && alert.subject == nil)
        #expect(CallAlert(userInfo: payload, action: UNNotificationDismissActionIdentifier) == nil)
    }

    @Test func theInviteToTheFirstCallStaysQuietWhileTheAppIsOpen() {
        func shown(_ userInfo: [String: String]) -> UNNotificationPresentationOptions {
            let content = UNMutableNotificationContent()
            content.userInfo = userInfo
            return content.foregroundPresentation
        }
        #expect(shown(["callKind": "intake"]) == [])
        for other in [["callKind": "morning"], ["callKind": "reminder"], ["kind": "intake"], [:]] {
            #expect(shown(other) == [.banner, .sound])
        }
    }

    @Test func otherNotificationsDoNotStartACall() {
        for value in ["manual", "checkin", "unknown", ""] {
            #expect(CallAlert(userInfo: ["callKind": value], action: tap) == nil)
        }
        #expect(CallAlert(userInfo: ["kind": "morning"], action: tap) == nil)
        #expect(CallAlert(userInfo: [:], action: tap) == nil)
    }

    @Test func aStartNotificationFromTheServerCarriesTheActionIntoTheCall() throws {
        let action = UUID(), task = UUID()
        let payload = ["callKind": "nudge", "actionId": action.uuidString.lowercased(), "taskId": task.uuidString.lowercased()]
        let alert = try #require(CallAlert(userInfo: payload, action: tap))
        let store = try #require(SampleData.store())
        store.startCall(alert.kind, about: alert.subject)
        let session = try #require(store.activeCall)
        #expect(session.kind == .nudge && session.shortCall == .action)
        let sent = try body(store.callStartInput(kind: session.kind, invitation: session.invitation))
        #expect(sent["kind"] as? String == "nudge" && sent["shortCallKind"] as? String == "action")
        #expect(sent["actionId"] as? String == action.uuidString && sent["taskId"] as? String == task.uuidString)
    }

    @Test func aStartNotificationWithoutTheActionStillOpensTheCall() throws {
        let alert = try #require(CallAlert(userInfo: ["callKind": "nudge", "actionId": 3, "taskId": "broken"], action: tap))
        let store = try #require(SampleData.store())
        let sent = try body(store.callStartInput(kind: alert.kind, invitation: alert.subject))
        #expect(sent["kind"] as? String == "nudge")
        #expect(sent["actionId"] == nil && sent["taskId"] == nil)
    }

    @Test func talkingFromTheReminderKeepsItsActionAndDoesNotStartTheTimer() async throws {
        let (store, reminder) = try await planned()
        let request = FocusReminders.request(for: reminder, now: store.sources.now())
        let intent = try #require(FocusReminders.intent(for: request, action: FocusReminders.callAction, owner: nil))
        #expect(intent == .call(reminder.start))
        await store.respondToReminder(intent)
        let call = try #require(store.activeCall)
        #expect(call.kind == .nudge)
        #expect(call.invitation?.actionID == reminder.start.nodeID && call.invitation?.taskID == reminder.taskID)
        #expect(store.focus == nil && store.startPrompt == nil)
    }

    @Test func talkingAboutAFinishedActionLeavesTheChoiceToTheServer() async throws {
        let (store, _) = try await planned()
        await store.respondToReminder(.call(.init(taskID: UUID(), nodeID: UUID(), minutes: 25)))
        let call = try #require(store.activeCall)
        #expect(call.kind == .nudge && call.invitation?.actionID == nil && call.invitation?.taskID == nil)
    }

    @Test func aCallOpenedBeforeTheScreenLoadsStillCarriesTheBackground() async throws {
        let server = SampleServer()
        let first = try #require(SampleData.store(server: server))
        await first.load()
        try await first.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        let opened = Store(api: first.api, database: first.database, sources: first.sources)
        try opened.memory.keep(.init(id: UUID(), text: "大学で研究をしている", basis: .userSaid, evidence: nil, dueOn: nil,
                                     answer: .accepted, masked: false, createdTask: nil), for: .role, from: .codex, at: .now)
        #expect(opened.profile == nil && opened.callFacts.isEmpty)
        let input = await opened.preparedCallStart(kind: .nudge, invitation: nil)
        #expect(input.personalFacts == [CallFact(topic: .role, text: "大学で研究をしている")])
        await server.disconnect()
        let offline = Store(api: first.api, database: first.database, sources: first.sources)
        #expect(await offline.preparedCallStart(kind: .morning, invitation: nil).personalFacts.isEmpty)
    }

    private func withoutPhone() async throws -> (Store, ScheduleLog) {
        let log = ScheduleLog(server: SampleServer(now: SampleScene.firstPlan.now(), scene: .firstPlan))
        let sample = try #require(SampleData.store(server: log.server, scene: .firstPlan))
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { try await log.respond(to: $0) })
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        await store.load()
        #expect(store.profile?.ringsForCalls != true && !store.sharesCallPlan)
        return (store, log)
    }

    @Test(arguments: [(200, false), (404, false), (500, true)])
    func decliningAnAgreedStartStopsTheServerNoticeWhileThePhoneIsOff(status: Int, warns: Bool) async throws {
        let (store, log) = try await withoutPhone()
        await log.answerDeclines(with: status)
        let piece = try #require(store.nowCard.piece)
        let index = try #require(store.tasks.firstIndex { $0.id == piece.taskId })
        store.tasks[index].plannedAt = store.sources.now()
        await store.reportDecline(piece.target, at: store.sources.now())
        let sent = try JSONDecoder().decode([String: UUID].self, from: #require(await log.declines.first))
        #expect(sent == ["actionId": piece.actionId])
        #expect(store.replies.note == (warns ? "見送りを送れませんでした。通知が届くことがあります。" : nil))
    }

    @Test func decliningASuggestionStaysOnThePhoneWhileCallsAreOff() async throws {
        let (store, log) = try await withoutPhone()
        let piece = try #require(store.nowCard.piece)
        let index = try #require(store.tasks.firstIndex { $0.id == piece.taskId })
        for planned in [nil, store.sources.now().addingTimeInterval(2 * 86_400)] {
            store.tasks[index].plannedAt = planned
            await store.reportDecline(piece.target, at: store.sources.now())
        }
        #expect(await log.declines.isEmpty)
    }

    @Test func agreedStartsAndFocusReachTheServerWhileThePhoneIsOff() async throws {
        let (store, log) = try await withoutPhone()
        #expect(await store.scheduleCalls(now: store.sources.now()))
        let schedule = try #require(await log.schedules.last)
        let rules = try #require(JSONSerialization.jsonObject(with: schedule) as? [String: Any])
        #expect(rules["ladder"] == nil)
        let piece = try #require(store.nowCard.piece)
        store.startNow(piece)
        await store.focusTracker.flush()?.value
        let recordings = await log.server.recordings
        #expect(recordings.map(\.nodeId) == [piece.actionId] && recordings.map(\.taskId) == [piece.taskId])
    }
}
