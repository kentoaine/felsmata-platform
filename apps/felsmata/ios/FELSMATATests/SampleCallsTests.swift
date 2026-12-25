import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct SampleCallsTests {
    private func sample(_ name: String) async throws -> Store {
        let demo = try #require(SampleCalls(name))
        let store = try #require(SampleData.store(scene: demo == .evening ? .night : .firstPlan, demo: demo))
        await store.load()
        demo.present(in: store)
        return store
    }

    @Test func theNotificationUsesTheActualActionAndCanOpenTheBrief() async throws {
        let store = try await sample("reminder")
        let reminder = try #require(store.sampleReminder)
        #expect(reminder.start.nodeID == store.nowCard.piece?.actionId)
        let request = FocusReminders.request(for: reminder, now: store.sources.now())
        let decline = try #require(FocusReminders.intent(for: request, action: FocusReminders.declineAction, owner: nil))
        await store.respondToReminder(decline)
        let prompt = try #require(store.startPrompt)
        await store.answerStartPrompt(prompt, reason: .tooBig)
        #expect(store.startPrompt?.step == .revise)
        #expect(store.task(prompt.target.taskID).flatMap(ConfirmationQueue.BriefPrompt.init) != nil)
    }

    @Test func startingAnotherReminderKeepsTheSampleTimerAndExplainsWhy() async throws {
        let store = try await sample("duringFocus")
        #expect(store.focus == store.nowCard.piece?.target)
        #expect(store.focusStartNotice == "今の集中を終えてから始められます。")
        store.handleFocus(.stop)
    }

    @Test func aSamplePhoneCanStayPrivateUntilTheChoiceIsMade() async throws {
        let store = try await sample("prompts")
        #expect(store.callPrompts.needsNotice(store.profile))
        #expect(!store.sharesCallPlan)
        store.callPrompts.choose(.gentle)
        #expect(store.sharesCallPlan)
        #expect(await store.scheduleCalls(now: store.sources.now()))
    }

    @Test(arguments: ["before_event", "action", "at_risk"])
    func shortCallsHaveASubjectAndAreBackedByTheLocalPlan(name: String) async throws {
        let store = try await sample(name)
        let session = try #require(store.activeCall)
        #expect(session.shortCall?.rawValue == name)
        #expect(session.phase == .talking && session.shortTimeout != nil)
        if name == "before_event" { #expect(session.shortContent?.title.contains("講義") == true) }
        else { #expect(session.shortContent?.target != nil) }
        await session.hangUp()
        #expect(store.activeCall == nil)
        #expect(store.startPrompt == nil)
    }

    @Test func theRecoveredSampleShowsTheMissingTitleAndTheNewOfferSeparately() async throws {
        let store = try await sample("recovered")
        let notice = try #require(store.confirmations.agreements.first)
        let waiting = try #require(store.confirmations.calls.first)
        #expect(store.activeCall == nil && store.showsConfirmations)
        #expect(notice.id == waiting.call.id && notice.titles == waiting.items.map(\.title))
        let session = CallSession(reviewing: waiting, store: store)
        #expect(session.items.count == 1 && ReviewSelection(session.items).ids.isEmpty)
        store.dismissAgreements(notice.id)
        #expect(store.confirmations.calls.first?.items == waiting.items)
        #expect(store.confirmations.agreements.isEmpty)
    }

    @Test(arguments: [true, false])
    func eveningReviewChangesTheSampleTaskOnlyWhenAccepted(accept: Bool) async throws {
        let store = try await sample("evening")
        let session = try #require(store.activeCall)
        #expect(session.phase == .review && session.kind == .evening)
        #expect(session.eveningSummary?.contains("明日") == true)
        let proposal = try #require(session.items.first)
        let target = try #require(store.pendingReviews.first?.items.first?.detail.taskId)
        #expect(store.task(target)?.plannedAt == nil)
        #expect(proposal.candidateID != nil && proposal.plannedStart != nil)
        if accept { #expect(await session.apply()) }
        else { await session.skipAll() }
        #expect(store.task(target)?.plannedAt == (accept ? proposal.plannedStart : nil))
        #expect(store.pendingReviews.isEmpty)
    }
}
