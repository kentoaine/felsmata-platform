import Foundation
import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct AgentIntroductionSessionTests {
    @Test func onlyAnExplicitlyStartedExchangeCanAppearForConfirmation() async throws {
        let name = "pending.introduction.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let fixture = try IntroductionFixture([.waiting, .ready, .declinedTask, .savedMemory])
        let store = fixture.store
        let original = AgentIntroductionSession(store: store, defaults: defaults)
        await original.refreshPending()
        #expect(await fixture.endpoint.methods.isEmpty)
        await original.resume()
        await original.start(fixture.endpoint.connectionID)
        original.pause()
        #expect(store.introductionCandidates.isEmpty)

        await AgentIntroductionSession(store: store, defaults: defaults).refreshPending()
        let first = try #require(store.introductionCandidates.first)
        #expect(first.item.topic == "report")
        #expect(first.exchange.firstPending == first.item && first.item.hasFixedSpeech)
        let task = first.exchange.dialogue(for: first.item, client: first.connection.clientName)
        #expect(task.question == "いま、どんな仕事を進めていますか？")
        #expect(task.answer == "レポートを書く" && task.dueOn == "2028-02-29")
        #expect(!task.inferred && task.evidence == nil)
        #expect(first.exchange.remaining == 2)
        let review = AgentIntroductionSession(store: store, defaults: defaults, candidate: first)
        await review.answer(first.item, accept: false)
        let second = try #require(store.introductionCandidates.first)
        #expect(second.item.topic == fixture.endpoint.memoryKey)
        #expect(second.item.label == "好み" && !second.item.hasFixedSpeech)
        let memory = second.exchange.dialogue(for: second.item, client: second.connection.clientName)
        #expect(memory.question == "どんな進め方が合っていますか？")
        #expect(memory.answer == "見出しを決める" && memory.source == "A" && memory.dueOn == nil)
        #expect(memory.inferred && memory.evidence == "前回も見出しから書き始めた")
        #expect(second.exchange.remaining == 1)
        await AgentIntroductionSession(store: store, defaults: defaults, candidate: first).answer(first.item, accept: true)
        await review.answer(second.item, accept: true)
        #expect(store.introductionCandidates.isEmpty)
        await AgentIntroductionSession(store: store, defaults: defaults).refreshPending()
        #expect(await fixture.endpoint.methods == ["POST", "GET", "PATCH", "PATCH"])
        #expect(await fixture.endpoint.decisions == [
            .init(key: "report", accept: false), .init(key: fixture.endpoint.memoryKey, accept: true),
        ])
        #expect(defaults.persistentDomain(forName: name)?.isEmpty != false)
    }

    @Test func leavingTheAppKeepsTheSameConnectionScreen() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let host = UIHostingController(rootView: ConnectionScreen(store: store))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()
        let screen = try #require(host.children.first)
        #expect(host.children.count == 1)

        host.rootView.left = true
        host.view.layoutIfNeeded()
        #expect(host.children == [screen])
        host.rootView.left = false
        host.view.layoutIfNeeded()
        #expect(host.children == [screen])
    }

    @Test func losingTheLastReplyAndClosingTheSheetRecoversWithOneRead() async throws {
        let name = "reopen.introduction.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let fixture = try IntroductionFixture([.second, .lost, .done, .waiting])
        let original = AgentIntroductionSession(store: fixture.store, defaults: defaults)
        await original.resume()
        await original.start(fixture.endpoint.connectionID)
        guard case .conversation(_, let exchange) = original.screen else { Issue.record("候補なし"); return }
        let current = try #require(exchange.current)
        await original.answer(current, accept: false)
        original.pause()
        let reopened = AgentIntroductionSession(store: fixture.store, defaults: defaults)
        await reopened.resume()
        await reopened.start(fixture.endpoint.connectionID)
        guard case .conversation(_, let done) = reopened.screen else { Issue.record("再開失敗"); return }
        #expect(done.phase == .done)
        #expect(await fixture.endpoint.methods == ["POST", "PATCH", "GET"])
        #expect(await fixture.endpoint.decisions.count == 1)
        #expect(defaults.persistentDomain(forName: name)?.isEmpty != false)
        await reopened.chooseAgain()
        await reopened.start(fixture.endpoint.connectionID)
        #expect(await fixture.endpoint.methods.last == "POST")
    }

    @Test func onlyTheSignedInOwnersApprovedConnectionCanReceiveTheQuestion() async throws {
        let fixture = try IntroductionFixture([.waiting], consent: false)
        let session = fixture.session
        await fixture.start()
        #expect(session.choices.isEmpty)
        fixture.store.profile?.aiConsentVersion = AIConsent.currentVersion
        await session.resume()
        #expect(session.choices.isEmpty)
        fixture.store.profile?.aiConsentAt = Timestamp.format(.now)
        await session.resume()
        #expect(session.choices.map(\.clientName) == ["A"])
        for invalid in fixture.store.agentConnections.connections.dropFirst() {
            await session.start(invalid.id)
        }
        #expect(await fixture.endpoint.methods.isEmpty)
        async let one: Void = session.start(fixture.endpoint.connectionID)
        async let two: Void = session.start(fixture.endpoint.connectionID)
        _ = await (one, two)
        #expect(await fixture.endpoint.methods == ["POST"])
        #expect(fixture.exchange?.phase == .waiting)
        #expect(fixture.exchange?.sourceLabel == "A")
        #expect(await fixture.endpoint.otherPaths.isEmpty)
    }

    @Test func onlyOneConfirmedDecisionAdvancesThePromptAndReloadsTasks() async throws {
        let fixture = try IntroductionFixture([.waiting, .opened, .ready, .second, .done])
        let session = fixture.session
        await fixture.start()
        await session.check()
        #expect(fixture.exchange?.phase == .opened)
        await session.check()
        let item = try #require(fixture.exchange?.current)
        let future = try #require(fixture.exchange?.items.last)
        await session.answer(future, accept: true)
        #expect(await fixture.endpoint.decisions.isEmpty)
        async let one: Void = session.answer(item, accept: true)
        async let two: Void = session.answer(item, accept: true)
        _ = await (one, two)
        await session.answer(item, accept: false)
        #expect(fixture.exchange?.current == future)
        #expect(await fixture.endpoint.decisions == [.init(key: "report", accept: true)])
        #expect(await fixture.endpoint.otherPaths.contains("GET /v1/tasks"))
        let afterTask = await fixture.endpoint.otherPaths
        await session.answer(future, accept: false)
        #expect(fixture.exchange?.phase == .done)
        #expect(fixture.exchange?.current == nil)
        #expect(await fixture.endpoint.otherPaths == afterTask)
        #expect(await fixture.endpoint.methods == ["POST", "GET", "GET", "PATCH", "PATCH"])
        #expect(await fixture.endpoint.decisions.last == .init(key: fixture.endpoint.memoryKey, accept: false))
    }

    @Test func aLostAnswerIsReadBackAndNeverAutomaticallyResent() async throws {
        let fixture = try IntroductionFixture([.ready, .lost, .second, .closed])
        await fixture.start()
        let item = try #require(fixture.exchange?.current)
        await fixture.session.answer(item, accept: true)
        #expect(fixture.exchange == nil)
        await fixture.session.answer(item, accept: true)
        await fixture.session.check()
        #expect(fixture.exchange?.current?.topic == fixture.endpoint.memoryKey)
        await fixture.session.end()
        #expect(fixture.session.screen == .ended)
        #expect(fixture.store.introductionCandidates.isEmpty)
        #expect(await fixture.endpoint.decisions == [.init(key: "report", accept: true)])
        #expect(await fixture.endpoint.methods == ["POST", "PATCH", "GET", "DELETE"])
    }

    @Test func anApprovedMemoryRefreshesContextAndDoesNotCreateOrDecomposeATask() async throws {
        let fixture = try IntroductionFixture([.ready, .declinedTask, .savedMemory])
        await fixture.start()
        let task = try #require(fixture.exchange?.current)
        await fixture.session.answer(task, accept: false)
        #expect(await fixture.endpoint.otherPaths.isEmpty)
        let memory = try #require(fixture.exchange?.current)
        #expect(memory.kind == .memory)
        await fixture.session.answer(memory, accept: true)
        #expect(fixture.exchange?.items.map(\.answer) == [.declined, .accepted])
        #expect(await fixture.endpoint.otherPaths == ["GET /v1/context", "POST /v1/plan/today"])
    }

    @Test func acceptingAnIntroductionOnlyHandsOffItsReplacementForSeparateReview() async throws {
        let fixture = try IntroductionFixture([.declinedTask, .requiresReplacement])
        await fixture.start()
        let old = "本文を先に書く"
        try fixture.store.memory.remember(changes: [.init(after: old)])
        let item = try #require(fixture.exchange?.current)
        await fixture.session.answer(item, accept: true)
        let decision = try #require(fixture.exchange?.items.last)
        #expect(decision.answer == .accepted && decision.topic == fixture.endpoint.memoryKey)
        #expect(decision.pendingContextId == fixture.endpoint.pendingContextID)
        #expect(decision.replacement?.id == fixture.endpoint.previousID)
        #expect(fixture.store.confirmations.introductions.isEmpty)
        let queue = fixture.store.confirmations.context
        #expect(queue.count == 2 && queue.first?.id == decision.pendingContextId)
        #expect(queue.first?.statement == decision.text)
        #expect(queue.first?.replacement?.id == fixture.endpoint.previousID)
        #expect(queue.first?.replacement?.before == old)
        #expect(queue.first?.question == "前は「本文を先に書く」と聞きました。今は「見出しを決める」ですか？")
        #expect(try fixture.store.memory.all().map(\.body) == [old])
        #expect(await fixture.endpoint.otherPaths == ["GET /v1/context", "POST /v1/plan/today"])
    }

    @Test(arguments: [true, false])
    func aConflictReadsTheServerDecisionWithoutSendingAnotherAnswer(accept: Bool) async throws {
        let fixture = try IntroductionFixture([.ready, .failure(409), .declinedTask])
        await fixture.start()
        let item = try #require(fixture.exchange?.current)
        await fixture.session.answer(item, accept: accept)
        #expect(fixture.exchange?.current?.kind == .memory)
        #expect(fixture.exchange?.items.first?.answer == .declined)
        #expect(await fixture.endpoint.decisions == [.init(key: "report", accept: accept)])
        #expect(await fixture.endpoint.methods == ["POST", "PATCH", "GET"])
        #expect(fixture.store.confirmations.introductions.first?.item.kind == .memory)
    }

    @Test func unconfirmedAnswersRequireAReadBeforeTheNextDecision() async throws {
        for result in [IntroductionEndpoint.Reply.ready, .declinedTask] {
            let fixture = try IntroductionFixture([.ready, result, .declinedTask])
            await fixture.start()
            let first = try #require(fixture.exchange?.current)
            await fixture.session.answer(first, accept: true)
            #expect(fixture.exchange == nil)
            await fixture.session.check()
            #expect(fixture.exchange?.current?.kind == .memory)
            #expect(await fixture.endpoint.methods == ["POST", "PATCH", "GET"])
            #expect(await fixture.endpoint.otherPaths.isEmpty)
        }
    }

    @Test func reconnectingAfterALostStartRequiresAnExplicitChoice() async throws {
        let fixture = try IntroductionFixture([.lost, .opened])
        await fixture.start()
        #expect(fixture.exchange == nil)
        await fixture.session.chooseAgain()
        #expect(await fixture.endpoint.methods == ["POST"])
        await fixture.session.start(fixture.endpoint.connectionID)
        #expect(fixture.exchange?.phase == .opened)
        #expect(await fixture.endpoint.methods == ["POST", "POST"])
    }

    @Test func leavingAndReturningChecksTheSameConversationWithoutStartingANewOne() async throws {
        let fixture = try IntroductionFixture([.waiting, .ready])
        await fixture.start()
        fixture.session.pause()
        await fixture.session.check()
        #expect(fixture.exchange == nil)
        #expect(await fixture.endpoint.methods == ["POST"])
        await fixture.session.resume()
        #expect(fixture.exchange?.phase == .ready)
        #expect(await fixture.endpoint.methods == ["POST", "GET"])
    }

    @Test func aLateReplyCannotReopenAPausedConversation() async throws {
        let fixture = try IntroductionFixture([.waiting, .ready, .opened])
        await fixture.start()
        await fixture.endpoint.during("/v1/mcp/introductions/") { fixture.session.pause() }
        await fixture.session.check()
        #expect(fixture.exchange == nil)
        await fixture.session.resume()
        #expect(fixture.exchange?.phase == .opened)
        #expect(await fixture.endpoint.methods == ["POST", "GET", "GET"])
    }

    @Test func revokingDuringTheTaskRefreshCannotRevealTheNextCandidate() async throws {
        let fixture = try IntroductionFixture([.ready, .second])
        await fixture.start()
        let first = try #require(fixture.exchange?.current)
        await fixture.endpoint.during("/v1/tasks") {
            await fixture.store.agentConnections.revoke(fixture.endpoint.connectionID)
        }
        await fixture.session.answer(first, accept: true)
        #expect(fixture.exchange == nil)
        #expect(fixture.session.choices.isEmpty)
        #expect(await fixture.endpoint.methods == ["POST", "PATCH"])
    }

    @Test func aRemoteWithdrawalUpdatesOnlyTheSignedInOwnersConsent() async throws {
        for sameOwner in [true, false] {
            let fixture = try IntroductionFixture([.waiting, .failure(404)])
            await fixture.start()
            let original = try #require(fixture.store.profile)
            var remote = original
            if !sameOwner { remote.userId = UUID() }
            remote.aiConsentAt = nil
            remote.aiConsentVersion = nil
            remote.wakeMinutes += 30
            await fixture.endpoint.setProfile(remote)
            await fixture.session.check()
            #expect(fixture.exchange == nil)
            #expect(fixture.store.profile?.userId == original.userId)
            #expect(fixture.store.profile?.wakeMinutes == original.wakeMinutes)
            #expect(fixture.store.profile?.allowsAdditionalAI == !sameOwner)
            if !sameOwner { #expect(fixture.session.screen == .problem(.signedOut, nil)) }
            #expect(await fixture.endpoint.otherPaths == ["GET /v1/me"])
        }
    }

    @Test(arguments: [401, 403, 404, 410])
    func aLostGrantOrExpiredConversationDoesNotLeaveCandidatesOnScreen(_ status: Int) async throws {
        let fixture = try IntroductionFixture([.ready, .failure(status)])
        await fixture.start()
        let previous = try #require(fixture.exchange?.current)
        await fixture.session.check()
        #expect(fixture.exchange == nil)
        #expect(fixture.store.introductionCandidates.isEmpty)
        await fixture.session.answer(previous, accept: true)
        await fixture.session.check()
        #expect(await fixture.endpoint.methods == ["POST", "GET"])
    }

    @Test func anotherSessionOrAnExpiredReplyCannotReplaceTheQuestion() async throws {
        for outcome in [IntroductionEndpoint.Reply.wrongID, .expired] {
            let fixture = try IntroductionFixture([.waiting, outcome])
            await fixture.start()
            await fixture.session.check()
            #expect(fixture.exchange == nil)
            #expect(await fixture.endpoint.methods == ["POST", "GET"])
        }
    }

    @Test func permissionAccountAndRevocationChangesRemoveThePreviousOwnersReply() async throws {
        for change in ["consent", "owner", "signOut", "revoke"] {
            let fixture = try IntroductionFixture([.ready])
            await fixture.start()
            let item = try #require(fixture.exchange?.current)
            #expect(fixture.store.introductionCandidates.count == 1)
            switch change {
            case "consent": fixture.store.profile?.aiConsentAt = nil
            case "owner": fixture.store.profile?.userId = UUID()
            case "signOut": fixture.store.schedulingStopped = true
            default: await fixture.store.agentConnections.revoke(fixture.endpoint.connectionID)
            }
            fixture.session.validateAccess()
            #expect(fixture.exchange == nil)
            #expect(fixture.store.introductionCandidates.isEmpty)
            #expect(fixture.session.choices.isEmpty)
            await fixture.session.answer(item, accept: true)
            #expect(await fixture.endpoint.methods == ["POST"])
            #expect(await fixture.endpoint.otherPaths.isEmpty)
        }
    }
}

/// アプリを離れると、OS は scenePhase を変え、環境の redactionReasons に .privacy を入れる。
private struct ConnectionScreen: View {
    let store: Store
    var left = false

    var body: some View {
        AgentIntroductionSheet()
            .environment(store)
            .environment(\.scenePhase, left ? .inactive : .active)
            .environment(\.redactionReasons, left ? .privacy : [])
    }
}
