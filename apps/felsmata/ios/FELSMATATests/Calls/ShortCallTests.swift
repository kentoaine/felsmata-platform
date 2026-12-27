import Foundation
import Testing
import UserNotifications
@testable import FELSMATA

@MainActor
struct ShortCallTests {
    private func loaded(_ scene: SampleScene = .firstPlan) async throws -> Store {
        let store = try #require(SampleData.store(scene: scene))
        await store.load()
        store.profile?.ringForCalls = true
        store.callPrompts.choose(.normal)
        return store
    }

    private func ringing(_ store: Store, subject: String, action: UUID? = nil, task: UUID? = nil) -> CallSession {
        var payload = ["shortCallKind": subject, "kind": "checkin"]
        payload["actionId"] = action?.uuidString
        payload["taskId"] = task?.uuidString
        let session = CallSession(sampleLines: [], notes: [], store: store, invitation: CallInvitation(payload))
        store.activeCall = session
        return session
    }

    @Test func theConversationHasNinetySecondsOnceItConnectsWithinSixty() {
        let start = ContinuousClock.now
        #expect(CallSession.shortDeadline(started: start, connected: nil) == start + .seconds(60))
        #expect(CallSession.shortDeadline(started: start, connected: start) == start + .seconds(90))
        #expect(CallSession.shortDeadline(started: start, connected: start + .seconds(20)) == start + .seconds(110))
    }

    @Test func theLimitHangsUpOffScreenAndAsksOnceWhenTheActionWasNotStarted() async throws {
        let store = try await loaded()
        let action = try #require(store.nowCard.piece)
        let session = ringing(store, subject: "action", action: action.actionId)
        store.tab = .call
        session.append("まだです", fromAI: false)
        session.scheduleShortEnd(started: .now - .seconds(96), connected: .now - .seconds(91))
        let timeout = try #require(session.shortTimeout)
        await timeout.value
        #expect(store.activeCall == nil && session.shortTimeout == nil)
        #expect(store.tab == .home && store.startPrompt?.target == action.target)
        store.replies.startPrompt = nil
        await session.hangUp()
        #expect(store.startPrompt == nil)
    }

    @Test(arguments: ["silence", "characterOnly", "time", "candidate", "startedAndStopped"])
    func silenceAnAgreementOrAPersonalStartEndsTheNudgeWithoutQuestions(reply: String) async throws {
        let store = try await loaded()
        let action = try #require(store.nowCard.piece)
        let session = ringing(store, subject: "action", action: action.actionId)
        if reply != "silence" { session.append("確認", fromAI: reply == "characterOnly") }
        switch reply {
        case "time":
            #expect(session.keepNote(.init(group: "plan", title: "準備", startAt: "2026-12-26 16:00"), group: .plan))
        case "candidate":
            #expect(session.keepNote(.init(group: "plan", title: "準備", candidateId: UUID()), group: .plan))
        case "startedAndStopped":
            store.startNow(action)
            try #require(store.focus == action.target)
            store.handleFocus(.stop)
            await store.focusTracker.flush()?.value
            #expect(store.focus == nil)
        default: break
        }
        await session.hangUp()
        #expect(store.activeCall == nil)
        #expect(store.startPrompt == nil)
        #expect(store.replies.today.askedAboutStarts?.contains(action.actionId) != true)
    }

    @Test func noClockForANormalConversationAndManualHangupCancelsTheLimit() async throws {
        let store = try await loaded()
        let ordinary = CallSession(kind: .checkin, store: store)
        ordinary.scheduleShortEnd(started: .now)
        #expect(ordinary.shortTimeout == nil)
        let session = ringing(store, subject: "before_event")
        session.scheduleShortEnd(started: .now, connected: .now)
        let timeout = try #require(session.shortTimeout)
        await session.hangUp()
        #expect(timeout.isCancelled)
        #expect(store.startPrompt == nil)
    }

    @Test func aConsultationTheUserStartedIsNeverCutOff() async throws {
        let store = try await loaded()
        let action = try #require(store.nowCard.piece)
        let nudge = try #require(CallAlert(userInfo: ["callKind": "nudge", "actionId": action.actionId.uuidString],
                                           action: UNNotificationDefaultActionIdentifier)?.subject)
        for invitation in [CallInvitation(startingAction: action.actionId, of: action.taskId), nudge] {
            let session = CallSession(sampleLines: [], notes: [], store: store, invitation: invitation)
            #expect(session.shortCall == .action && session.shortContent?.target == action.target)
            session.scheduleShortEnd(started: .now)
            #expect(session.shortTimeout == nil)
            session.scheduleShortEnd(started: .now - .seconds(600), connected: .now - .seconds(590))
            #expect(session.shortTimeout == nil)
        }
        let checkin = CallSession(sampleLines: [], notes: [], store: store)
        checkin.prepareCall(.init(callId: UUID(), conversationToken: "sample", variables: [:], shortCallKind: "at_risk"))
        checkin.scheduleShortEnd(started: .now, connected: .now)
        #expect(checkin.shortCall == .atRisk && checkin.shortTimeout == nil)
    }

    @Test func theEarlierEventAndOnlyTheActionThatFitsAreVisible() async throws {
        let store = try await loaded()
        let content = store.shortCallContent(.beforeEvent, invitation: nil)
        #expect(content.title.contains("講義") && !content.title.contains("チームMTG"))
        let action = try #require(store.nextAction)
        #expect(content.detail?.contains(action.action.title) == true)
        #expect(content.target == nil)
        let long = try await loaded(.long)
        let later = long.shortCallContent(.beforeEvent, invitation: nil)
        #expect(later.title.contains("チームMTG"))
        #expect(later.detail?.contains("講義") == false)
    }

    @Test func aNudgeStartsExactlyTheChosenActionAndDoesNotAskForAReason() async throws {
        let store = try await loaded()
        let next = try #require(store.nowCard.piece)
        let other = try #require(store.plan?.decision?.blocks.first { $0.actionId != next.actionId })
        let session = ringing(store, subject: "action", action: other.actionId)
        #expect(session.shortContent?.target == other.target)
        store.tab = .condition
        session.beginFromCall(next.target)
        #expect(store.focus == nil)
        session.beginFromCall(other.target)
        await store.focusTracker.flush()?.value
        #expect(store.focus == other.target && store.tab == .home)
        #expect(store.activeCall == nil)
        #expect(store.startPrompt == nil)
        store.handleFocus(.stop)
        await store.focusTracker.flush()?.value
    }

    @Test func aCompletedOrDeletedSubjectDoesNotRedirectToAnotherActionOrDeadline() async throws {
        let store = try await loaded()
        let piece = try #require(store.nowCard.piece)
        let index = try #require(store.tasks.firstIndex { $0.id == piece.taskId })
        let session = ringing(store, subject: "action", action: piece.actionId)
        store.tasks[index].setAction(piece.actionId, done: true)
        #expect(session.shortContent?.target == nil)
        await session.hangUp()
        #expect(store.startPrompt == nil)
        let deadlines = try await loaded(.short)
        let other = try #require(deadlines.shortage)
        let risk = ringing(deadlines, subject: "at_risk", task: UUID())
        #expect(risk.shortContent?.target == nil)
        await risk.hangUp()
        let call = ringing(deadlines, subject: "at_risk", task: other.taskId)
        let task = try #require(deadlines.task(other.taskId))
        let step = try #require(deadlines.nextStep(for: task))
        #expect(call.shortContent?.target?.nodeID == step.id)
        await call.hangUp()
    }

    @Test func anExpiredSubjectIsNotPresentedEvenWhenTheTaskIsStillOpen() async throws {
        let store = try await loaded()
        var piece = try #require(store.nowCard.piece)
        piece.end = store.sources.now().timeIntervalSince1970 * 1000
        piece.start = piece.end - 600_000
        store.plan?.decision?.blocks = [piece]
        let session = ringing(store, subject: "action", action: piece.actionId)
        #expect(session.shortContent?.target == nil)
        await session.hangUp()
        #expect(store.startPrompt == nil)
    }

    @Test(arguments: [true, false])
    func anUnknownSubjectStillEndsAtEitherShortCallLimit(connected: Bool) async throws {
        let store = try await loaded()
        let session = ringing(store, subject: "before_event")
        session.scheduleShortEnd(started: .now)
        let prior = try #require(session.shortTimeout)
        defer { prior.cancel() }
        session.prepareCall(.init(callId: UUID(), conversationToken: "sample", variables: [:], shortCallKind: "future"))
        let started = ContinuousClock.now - .seconds(connected ? 92 : 61)
        session.scheduleShortEnd(started: started, connected: connected ? .now - .seconds(91) : nil)
        #expect(prior.isCancelled)
        let deadline = try #require(session.shortTimeout)
        await deadline.value
        #expect(store.activeCall == nil && session.shortTimeout == nil)
        #expect(store.startPrompt == nil && session.shortContent?.target == nil)
    }

    @Test func oldAndNewRepliesCanOmitTheVoiceConfiguration() throws {
        let store = try #require(SampleData.store())
        let original = #"{"callId":"\#(UUID())","conversationToken":"sample","variables":{}}"#
        let old = try APIClient.decoder.decode(CallStartResponse.self, from: Data(original.utf8))
        let invitation = CallInvitation(["kind": "before_event"])
        let session = CallSession(kind: invitation.kind, store: store, invitation: invitation)
        session.prepareCall(old)
        #expect(session.shortCall == .beforeEvent)
        #expect(session.configuration(response: old, started: .now).customLlmExtraBody == nil)
        var current = old
        current.shortCallKind = "future"
        session.prepareCall(current)
        #expect(session.shortCall?.heading == "短い電話")
        #expect(session.shortContent != nil)
        current.shortCallKind = "at_risk"
        let checkin = CallSession(kind: .checkin, store: store)
        checkin.prepareCall(current)
        #expect(checkin.shortCall == .atRisk && checkin.eveningSummary == nil)
        current.shortCallKind = nil
        current.variables["verified_plan_summary"] = "今日の予定は3件。残りは1件。明日は表から。"
        let evening = CallSession(kind: .evening, store: store)
        evening.prepareCall(current)
        #expect(evening.eveningSummary == current.variables["verified_plan_summary"])
        #expect(evening.shortCall == nil)
    }
}
