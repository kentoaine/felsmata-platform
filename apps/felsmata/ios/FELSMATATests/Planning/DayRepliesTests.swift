import Foundation
import Testing
@testable import FELSMATA

private actor RecordingTransport {
    let server: SampleServer
    var reactionStatus = 204
    var offline = false
    private(set) var plans: [[String: Any]] = []
    private(set) var reactions: [[String: Any]] = []

    init(_ server: SampleServer) { self.server = server }

    func fail(reactions status: Int) { reactionStatus = status }
    func goOffline() { offline = true }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if offline { throw APIClient.Failure.offline }
        let path = request.url?.path ?? ""
        let body = try request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        if path.hasSuffix("/plan/today") { plans.append(body) }
        if path.hasSuffix("/recommendations/reactions") {
            reactions.append(body)
            let url = try #require(request.url)
            return (Data("{}".utf8), try #require(HTTPURLResponse(url: url, statusCode: reactionStatus, httpVersion: nil, headerFields: nil)))
        }
        return try await server.respond(to: request)
    }
}

@MainActor
struct DayRepliesTests {
    private func store(_ scene: SampleScene?) throws -> (Store, RecordingTransport) {
        let now = (scene ?? .usual).now()
        let server = SampleServer(now: now, scene: scene)
        let transport = RecordingTransport(server)
        let sample = try #require(SampleData.store(server: server, scene: scene))
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { try await transport.respond(to: $0) })
        return (Store(api: api, database: sample.database, sources: sample.sources), transport)
    }

    private func startPiece(_ store: Store) throws -> DayDecision.Piece {
        guard case .start(let piece) = store.nowCard else { throw APIClient.Failure.offline }
        return piece
    }

    @Test(arguments: [SampleScene.usual, nil])
    func notNowChangesTheCardAndTellsThePlanUntilWhen(scene: SampleScene?) async throws {
        let (store, transport) = try store(scene)
        await store.load()
        let piece = try startPiece(store)
        await store.declineNow(piece)
        #expect(store.nowCard.piece != nil)
        #expect(store.nowCard.piece?.actionId != piece.actionId)
        #expect(store.replies.held == nil)
        let sent = try #require(await transport.plans.last?["declined"] as? [[String: Any]])
        #expect(sent.map { $0["actionId"] as? String } == [piece.actionId.uuidString.lowercased()])
        #expect(await transport.reactions.isEmpty)

        let prompt = try #require(store.startPrompt)
        await store.answerStartPrompt(prompt, reason: .wrongPlace)
        await store.sendReactions()?.value
        let reactions = await transport.reactions
        #expect(reactions.count == 1)
        #expect(reactions.first?["kind"] as? String == "not_now")
        #expect(reactions.first?["reason"] as? String == "wrong_place")
        #expect(reactions.first?["plannedMinutes"] as? Int == piece.minutes)
        #expect(store.replies.awaitingReason == nil)
    }

    @Test func aReasonIsOptionalAndTheReplyIsSentWithTheNextAction() async throws {
        let (store, transport) = try store(.usual)
        await store.load()
        await store.declineNow(try startPiece(store))
        let next = try #require(store.nowCard.piece)
        await store.lightenNow(next)
        await store.sendReactions()?.value
        let reactions = await transport.reactions
        #expect(reactions.map { $0["kind"] as? String } == ["not_now", "lighter"])
        #expect(reactions.first?["reason"] == nil)
        #expect(await transport.plans.last?["lighterUntil"] != nil)
    }

    @Test(arguments: [SampleScene.usual, nil])
    func lighterNeverLeavesTheSameCard(scene: SampleScene?) async throws {
        let (store, _) = try store(scene)
        await store.load()
        let piece = try startPiece(store)
        await store.lightenNow(piece)
        let next = store.nowCard.piece
        #expect(next?.actionId != piece.actionId || (next?.minutes ?? 0) < piece.minutes)
    }

    @Test func retryingAReplyKeepsItsEventAndRejectedRepliesAreDropped() async throws {
        let (store, transport) = try store(.usual)
        await store.load()
        await transport.fail(reactions: 503)
        store.startNow(try startPiece(store))
        await store.sendReactions()?.value
        #expect(store.replies.queue.count == 1)
        await store.sendReactions()?.value
        let events = await transport.reactions.compactMap { $0["eventId"] as? String }
        #expect(events.count == 2 && Set(events).count == 1)
        await transport.fail(reactions: 404)
        await store.sendReactions()?.value
        #expect(store.replies.queue.isEmpty)
    }

    @Test(arguments: [SampleScene.usual, nil])
    func tiredRestsWithoutLeavingAReplyOnTheServer(scene: SampleScene?) async throws {
        let (store, transport) = try store(scene)
        await store.load()
        let now = store.sources.now()
        await store.feel(.tired(at: now))
        guard case .rest(let until) = store.nowCard else { Issue.record("休みにならない"); return }
        #expect(abs(until.timeIntervalSince(now) - 900) < 1)
        #expect(await transport.reactions.isEmpty)
        #expect(await transport.plans.last?["tiredAt"] as? String == Timestamp.format(now))
        await store.feel(.usual)
        #expect(store.nowCard.piece != nil)
        #expect(await transport.plans.last?["tiredAt"] == nil)
    }

    @Test func repliesStillWorkWithoutAConnection() async throws {
        let (store, transport) = try store(.usual)
        await store.load()
        await transport.goOffline()
        let piece = try startPiece(store)
        await store.declineNow(piece)
        let second = try #require(store.nowCard.piece)
        #expect(second.actionId != piece.actionId)
        await store.lightenNow(second)
        #expect(store.nowCard.piece?.actionId != second.actionId)
        await store.feel(.tired(at: store.sources.now()))
        guard case .rest = store.nowCard else { Issue.record("休みにならない"); return }
    }

    @Test func aMissingPlanIsACardToo() async throws {
        let (store, transport) = try store(.usual)
        #expect(store.nowCard == .loading)
        await store.load()
        store.plan = nil
        await transport.goOffline()
        #expect(await store.refreshPlan() == false)
        #expect(store.nowCard == .failed)
    }

    @Test func goodOverridesTheMeasuredNightAndMeasurementsStayOnTheDevice() async throws {
        let (store, transport) = try store(.short)
        await store.load()
        let before = try #require(await transport.plans.last)
        #expect(before["rest"] as? String == "very_short" || before["rest"] as? String == "short")
        #expect(before["easeToday"] == nil && before["sleep"] == nil && before["sleepMinutes"] == nil)
        let start = try #require((before["dayStart"] as? String).flatMap(Timestamp.parse))
        #expect(start.timeIntervalSince1970.truncatingRemainder(dividingBy: 1800) == 0)
        await store.feel(.good)
        #expect(await transport.plans.last?["rest"] as? String == "usual")
        await store.feel(.usual)
        #expect(await transport.plans.last?["rest"] as? String == before["rest"] as? String)
    }

    @Test func movingOthersAsideReducesTheShortage() async throws {
        let (store, _) = try store(.short)
        await store.load()
        let outlook = try #require(store.shortage)
        let before = outlook.shortageMinutes
        await store.setAsideOthers(for: outlook)
        #expect((store.shortage?.shortageMinutes ?? 0) < before)
        #expect(store.plan?.decision?.blocks.allSatisfy { $0.taskId == outlook.taskId } == true)
        #expect(store.replies.note != nil)
    }

    @Test func failedAndOutOfDatePlansDoNotClaimHealthAdjustmentsOrShortages() async throws {
        let (store, _) = try store(.short)
        await store.load()
        let outlook = try #require(store.shortage)
        #expect(store.shortage(for: outlook.taskId) == outlook)
        #expect(store.capacity.decision != nil)
        store.planFailed = true
        #expect(store.capacity.decision == nil)
        #expect(store.shortage(for: outlook.taskId) == nil)
        store.planFailed = false
        store.plan?.date = "2024-01-01"
        #expect(store.capacity.decision == nil && store.shortage == nil)
    }

    @Test func aTaskPauseAndUndoRemainDistinctFromDecliningJustOneAction() async throws {
        let (store, transport) = try store(.usual)
        await store.load()
        let task = try #require(store.nextAction?.task)
        let now = store.sources.now()
        let first = try #require(task.actions.first { !$0.done })
        store.replies.decline(first.id, now: now)
        await store.pauseForToday(task.id, paused: true)
        #expect(store.replies.isPaused(task, at: now))
        #expect(store.replies.lastPause == task.id)
        #expect(store.nextAction?.task.id != task.id)
        let future = store.upcomingDays.first { day in day.entries.contains { $0.taskID == task.id } }
        #expect(future?.id == Timestamp.planDay(now.addingTimeInterval(86_400)))
        let sent = try #require(await transport.plans.last?["declined"] as? [[String: String]])
        #expect(Set(sent.compactMap { $0["actionId"].flatMap(UUID.init(uuidString:)) }) == Set(task.actions.filter { !$0.done }.map(\.id)))
        await store.pauseForToday(task.id, paused: false)
        #expect(store.replies.lastPause == nil)
        #expect(!store.replies.isPaused(task, at: now))
        #expect(store.replies.exclusions(for: [task], at: now).map(\.actionId) == [first.id])
    }

    @Test func backgroundReplanLoadsThePausedTaskBeforeSendingItsActionIDs() async throws {
        let (store, transport) = try store(.usual)
        await store.load()
        let task = try #require(store.nextAction?.task)
        let now = store.sources.now()
        let ids = Set(task.actions.filter { !$0.done }.map(\.id))
        store.replies.setPaused(true, taskID: task.id, at: now)
        let rows = store.taskRows
        store.apply(TasksResponse(categories: [], tasks: []), now: now)
        #expect(!store.reminderRows(rows, at: now).contains { $0.id == task.id })
        let previous = await transport.plans.count
        #expect(await store.refreshPlan(now: now, reloadingTasks: true))
        #expect(await transport.plans.count == previous + 1)
        let sent = try #require(await transport.plans.last?["declined"] as? [[String: String]])
        #expect(Set(sent.compactMap { $0["actionId"].flatMap(UUID.init(uuidString:)) }) == ids)
        #expect(store.nextAction?.task.id != task.id)
        await transport.goOffline()
        #expect(await !store.refreshPlan(now: now, reloadingTasks: true))
        #expect(store.planFailed)
        #expect(store.currentPlan(at: now) == nil)
    }

    @Test func settingAsideReleasesAgreedStartsThatCanWaitButKeepsUrgentOnes() async throws {
        let (store, _) = try store(.short)
        await store.load()
        let now = store.sources.now()
        let outlook = try #require(store.shortage)
        let others = store.openTasks.filter { $0.id != outlook.taskId }
        #expect(others.count >= 2)
        func agree(_ task: TaskItem, dueAt: Date?) throws -> DayDecision.Piece {
            let index = try #require(store.tasks.firstIndex { $0.id == task.id })
            store.tasks[index].dueAt = dueAt
            var piece = try #require(store.plan?.decision?.blocks.first)
            piece.taskId = task.id
            piece.actionId = UUID()
            piece.agreed = true
            piece.reasons = [.init(kind: .agreed)]
            return piece
        }
        let later = try agree(others[0], dueAt: nil)
        let urgent = try agree(others[1], dueAt: now.addingTimeInterval(3600))
        store.plan?.decision?.blocks += [later, urgent]
        await store.setAsideOthers(for: outlook)
        let released = Set(store.replies.declinedActions(at: now).map(\.actionId))
        #expect(released.contains(later.actionId))
        #expect(!released.contains(urgent.actionId))
    }

    @Test func answeringShowsWhatChangedAndRemovesTheQuestion() async throws {
        let (store, _) = try store(.norecord)
        await store.load()
        let question = try #require(store.plan?.decision?.question)
        await store.answer(question, with: try #require(question.options.first))
        #expect(store.plan?.decision?.question == nil)
        #expect(store.replies.note == "来週から、この時間に作業を置かない")
        #expect(!store.replies.answerFailed)
    }

    @Test func aTimeInTheAnswerIsKeptOnTheDeviceOnceAndThePlanIsReadOnce() async throws {
        let (store, transport) = try store(.norecord)
        await store.load()
        let question = try #require(store.question)
        let plans = await transport.plans.count
        await store.answer(question, with: try #require(question.options.first))
        let block = try #require(store.lifeBlocks.first)
        let day = Timestamp.planCalendar.component(.weekday, from: store.sources.now())
        #expect(block.schedule == .weekly(weekdays: [day], startMinute: 645, endMinute: 735))
        #expect(await transport.plans.count == plans + 1)

        await store.answer(question, with: try #require(question.options.first))
        #expect(try store.database.lifeBlocks() == [block])
        #expect(await transport.plans.count == plans + 1)
    }

    @Test func answeringAgainReplacesTheTimeKeptForTheSameQuestion() async throws {
        let (store, _) = try store(.norecord)
        await store.load()
        let question = try #require(store.question), option = try #require(question.options.first)
        await store.answer(question, with: option)
        let answered = try #require(store.lifeBlocks.first)
        var moved = answered
        moved.schedule = .weekly(weekdays: [1], startMinute: 480, endMinute: 540)
        await (try store.saveLifeBlock(moved)).value
        await store.answer(question, with: option)
        #expect(try store.database.lifeBlocks() == [answered])
    }

    @Test func anAnswerWithoutATimeLeavesTheDeviceAlone() async throws {
        let (store, transport) = try store(.norecord)
        await store.load()
        let question = try #require(store.question)
        let plans = await transport.plans.count
        await store.answer(question, with: try #require(question.options.last))
        #expect(store.lifeBlocks.isEmpty && store.question == nil)
        #expect(await transport.plans.count == plans)
    }

    @Test func answeringAboutAPendingCandidateUsesItsNameAndIdentity() async throws {
        let (store, _) = try store(.norecord)
        await store.load()
        let candidate = try #require(store.intake.pending.first { $0.kind == .routine })
        var question = try #require(store.question)
        question.contextId = candidate.id
        await store.answer(question, with: try #require(question.options.first))
        #expect(store.lifeBlocks.map(\.id) == [candidate.id])
        #expect(store.lifeBlocks.first?.name == candidate.statement)
        #expect(!store.intake.pending.contains(candidate))
    }

    @Test func anActionThatCannotBeSplitRunsForItsWholeLength() async throws {
        let (store, _) = try store(.long)
        await store.load()
        let piece = try startPiece(store)
        #expect(piece.minutes == 90 && !piece.part.more)
        let now = Date.now
        store.startNow(piece, at: now)
        let session = try #require(store.focusTracker.session)
        #expect(session.minutes == 90 && session.more == false)
        #expect(FocusAlarm.reminder(session, now: now)?.date == session.startedAt.addingTimeInterval(90 * 60))
        #expect(store.focusedPreparation == store.task(piece.taskId)?.preparation && store.focusedPreparation != nil)
        store.handleFocus(.stop, at: now)
        await store.focusTracker.flush()?.value
    }

    @Test(arguments: [(false, 90, false), (true, 50, true), (nil, 50, true)])
    func anUnplannedLongActionIsOnlyKeptWholeWhenItCannotBeSplit(splittable: Bool?, minutes: Int, more: Bool) async throws {
        let (store, _) = try store(.long)
        await store.load()
        let piece = try startPiece(store)
        store.plan = nil
        var row = try #require(store.taskRows.first { $0.id == piece.taskId })
        row.fmTaskNodes?[0].splittable = splittable
        store.mergeTasks([row])
        let length = store.focusLength(of: piece.target)
        #expect(length.minutes == minutes && length.more == more)
    }

    @Test func aFailedAnswerKeepsTheQuestion() async throws {
        let (store, transport) = try store(.norecord)
        await store.load()
        await transport.goOffline()
        let question = try #require(store.plan?.decision?.question)
        await store.answer(question, with: try #require(question.options.first))
        #expect(store.plan?.decision?.question == question)
        #expect(store.replies.answerFailed && store.replies.answering == nil)
    }

    @Test func repliesSurviveARelaunchAndDisappearOnTheNextPlanDay() throws {
        let name = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let owner = UUID(), action = UUID()
        let night = try #require(Timestamp.parse("2026-12-12T03:30:00+09:00"))
        let replies = DayReplies(owner: owner, defaults: defaults)
        replies.decline(action, now: night)
        replies.lighten(now: night)
        replies.feel(.good, now: night)
        replies.add(Reaction(.notNow, to: .init(actionId: action, taskId: UUID(), title: "", start: 0, end: 600_000), at: night))

        let restored = DayReplies(owner: owner, defaults: defaults)
        #expect(restored.declinedActions(at: night).map(\.actionId) == [action])
        #expect(restored.lighterUntil(at: night) == night.addingTimeInterval(3600))
        #expect(restored.feeling(at: night) == .good)
        #expect(restored.queue.count == 1)
        let morning = night.addingTimeInterval(35 * 60)
        #expect(restored.declinedActions(at: morning).isEmpty)
        #expect(restored.lighterUntil(at: morning) == nil)
        #expect(restored.feeling(at: morning) == nil)
        #expect(DayReplies(owner: UUID(), defaults: defaults).queue.isEmpty)
        restored.clear()
        #expect(DayReplies(owner: owner, defaults: defaults).queue.isEmpty)
    }

    @Test func focusRunsForThePlannedPieceAndNeverCompletesByItself() async throws {
        let (store, _) = try store(.night)
        await store.load()
        let piece = try startPiece(store)
        #expect(piece.minutes == 10 && piece.part.more)
        let now = Date.now
        store.startNow(piece, at: now)
        let session = try #require(store.focusTracker.session)
        #expect(session.minutes == 10 && session.more == true)
        #expect(store.watchActionTitle == "\(piece.title)・10分")
        #expect(FocusAlarm.reminder(session, now: now)?.date == session.startedAt.addingTimeInterval(600))
        store.handleFocus(.tick, at: now.addingTimeInterval(601))
        #expect(store.focusTracker.session?.phase == .focusEnded)
        #expect(store.focusedAction?.done == false)
        await store.leaveFocus(at: now.addingTimeInterval(602))
        #expect(store.focus == nil)
        #expect(store.task(piece.taskId)?.pendingAction(piece.actionId) != nil)
    }
}
