import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct ConfirmationQueueTests {
    @Test func countsDecisionsAndLeavesOutRecordingsWithoutAnAction() throws {
        let store = try #require(SampleData.store())
        #expect(store.confirmations.count == 0)
        let call = CallDTO(id: UUID(), kind: "manual", startedAt: .now, summary: "")
        let items = ["メモを作る", "見直す"].map {
            CallItemDTO(id: UUID(), callId: call.id, itemGroup: "task", title: $0, detail: CallItemDetail())
        }
        store.pendingReviews = [PendingReview(call: call, items: items)]
        store.unfinishedCalls = [TranscriptRecord(callId: UUID().uuidString, at: .now, text: "")]
        store.inbox = [InboxItem(id: UUID(), title: "調べる", symbol: "tray")]
        let offer = TeamTaskDTO(id: UUID(), groupId: UUID(), groupName: "チーム", title: "準備", status: "todo")
        store.teamOffers = [offer]
        func notice(review: Bool, retry: Bool) -> CaptureNotice {
            CaptureNotice(id: UUID(), finishedAt: .now, text: "", canRetry: retry,
                          detail: nil, isDeferred: false, needsReview: review)
        }
        let notices = [notice(review: false, retry: false), notice(review: true, retry: true), notice(review: false, retry: true)]
        let queue = ConfirmationQueue(store: store, notices: notices)
        #expect(queue.recordings.map(\.id) == notices.dropFirst().map(\.id))
        #expect(queue.count == 7)
        #expect(store.confirmations.count == 5)
        store.replies.deferTeamOffer(offer.id, at: store.sources.now())
        #expect(store.confirmations.count == 4)
        #expect(store.teamOffers == [offer])
    }

    @Test func aQuestionAndItsContextItemOnlyNeedOneDecision() async throws {
        let store = try await ContextServer().store()
        store.intake.paste.text = "集中するのは朝がいい"
        await store.submitIntake(.paste)
        let id = try #require(store.intake.pending.first?.id)
        let question = DayDecision.Question(id: "q", text: "朝にする？", options: [
            .init(id: "yes", label: "はい", outcome: "accept")
        ], topic: .context, contextId: id)
        store.plan?.decision = DayDecision(question: question)
        #expect(store.confirmations.question?.id == question.id)
        #expect(!store.confirmations.context.contains { $0.id == id })
        let count = store.confirmations.count
        store.plan?.decision?.question = nil
        #expect(store.confirmations.context.contains { $0.id == id })
        #expect(store.confirmations.count == count)
    }

    @Test func aPlanningQuestionReplacesOnlyItsOwnTaskPrompt() throws {
        let sample = try TaskDayPlanTests.sample()
        let store = try #require(SampleData.store(server: SampleServer(now: sample.now)))
        var task = sample.task
        let first = TaskQuestion(id: UUID(), text: "どこから始める？", options: ["前半", "後半"])
        let second = TaskQuestion(id: UUID(), text: "形式は？", options: ["文", "図"])
        task.questions = [first, second]
        store.tasks = [task]
        store.plan = sample.plan
        store.plan?.decision = DayDecision(question: .init(id: "task-\(first.id.uuidString)", text: first.text,
            options: [.init(id: "first", label: "前半", outcome: "accept")], topic: .task, taskId: task.id))
        #expect(store.confirmations.question != nil)
        #expect(store.confirmations.taskPrompts.map(\.id) == [second.id])
        #expect(store.confirmations.count == 2)
        store.plan?.decision?.question = nil
        #expect(store.confirmations.taskPrompts.map(\.id) == [first.id, second.id])
        store.tasks[0].statusIsDone = true
        #expect(store.confirmations.count == 0)
    }

    @Test func openingConfirmationsDismissesCoveringSheetsAndSelectsHome() throws {
        let store = try #require(SampleData.store())
        store.tab = .condition
        store.showsSettings = true
        store.showsCapacity = true
        store.openConfirmations()
        #expect(store.tab == .home && store.showsConfirmations)
        #expect(!store.showsSettings && !store.showsCapacity)
    }

    @Test func teamDeferralIsLocalToOneOwnerAndOnePlanningDay() throws {
        let name = "team.defer.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let owner = UUID(), offer = UUID()
        let now = try #require(Timestamp.parse("2026-12-24T03:59:00+09:00"))
        DayReplies(owner: owner, defaults: defaults).deferTeamOffer(offer, at: now)
        let replies = DayReplies(owner: owner, defaults: defaults)
        #expect(replies.deferredTeamOffers(at: now) == [offer])
        #expect(DayReplies(owner: UUID(), defaults: defaults).deferredTeamOffers(at: now).isEmpty)
        #expect(replies.deferredTeamOffers(at: now.addingTimeInterval(60)).isEmpty)
        #expect(replies.queue.isEmpty)
    }

    @Test func aFailedTeamRequestStaysAvailable() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let id = try #require(UUID(uuidString: "00000000-0000-4000-8000-000000000023"))
        let group = try #require(UUID(uuidString: "00000000-0000-4000-8000-000000000024"))
        let offer = TeamTaskDTO(id: id, groupId: group, groupName: "チーム", title: "準備", status: "todo")
        store.teamOffers = [offer]
        await server.fail("POST /v1/groups/\(offer.groupId.uuidString)/tasks/\(offer.id.uuidString)/plan")
        await #expect(throws: APIClient.Failure.offline) { try await store.takeTeamTask(offer) }
        #expect(store.confirmations.team == [offer])
    }
}
