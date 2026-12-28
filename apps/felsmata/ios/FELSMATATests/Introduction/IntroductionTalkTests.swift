import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct IntroductionTalkTests {
    private struct Sent: Decodable, Equatable {
        let accept: Bool
        let text: String
    }

    private struct Started: Decodable {
        let questions: [Introduction.Question]
        let followUp: Bool?
    }

    private func decoded<Value: Decodable>(_ bodies: [String]) throws -> [Value] {
        try bodies.map { try JSONDecoder().decode(Value.self, from: Data($0.utf8)) }
    }

    @Test func onlyWhatWasAcceptedStaysOnThisPhoneAndLeavesItMasked() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = IntroductionTalk(store: store)
        await talk.connect(.codex)
        guard case .open(let progress, let first) = talk.stage else { Issue.record("つながっていない"); return }
        #expect(first?.phase == .waiting)
        #expect(progress.link?.url == TalkServer.link)

        await fixture.server.answer(.role, ["田中さんと研究をしている"])
        await fixture.server.answer(.projects, ["ナギの動画を作る", "図をまとめる"], then: .review)
        await talk.refresh()
        #expect(talk.introduction?.items.map(\.text) == ["＊＊＊さんと研究をしている", "＊＊＊の動画を作る", "図をまとめる"])
        #expect(try fixture.database.introductionProgress()?.link == nil)

        let items = try #require(talk.introduction?.items)
        talk.answer([items[1]], accept: false)
        talk.answer([items[1]], accept: true)
        #expect(talk.unanswered == 2)
        talk.answer(talk.introduction?.pending ?? [], accept: true)
        await talk.waitForChoices()
        let sent: [Sent] = try decoded(await fixture.server.bodies("PATCH"))
        #expect(sent == [.init(accept: false, text: "＊＊＊の動画を作る"), .init(accept: true, text: "＊＊＊さんと研究をしている"),
                         .init(accept: true, text: "図をまとめる")])
        #expect(talk.introduction?.phase == .done)
        #expect(try store.memory.facts().map(\.body) == ["＊＊＊さんと研究をしている", "図をまとめる"])

        await talk.close()
        #expect(talk.stage == .choosing)
        #expect(await fixture.server.bodies("DELETE").count == 1)
        #expect(try fixture.database.introductionProgress() == nil)
        #expect(try store.memory.facts().count == 2)
    }

    @Test func returnsToTheSameTalkAfterTheAppWasTerminated() async throws {
        let fixture = try TalkFixture()
        let before = IntroductionTalk(store: fixture.store())
        await before.connect(.claudeCode)

        #expect(!before.reopens())

        let waiting = IntroductionTalk(store: fixture.store())
        #expect(waiting.reopens())
        #expect(!waiting.reopens())
        guard case .open(let progress, .none) = waiting.stage else { Issue.record("待つ画面に戻らない"); return }
        #expect(progress.entry == .claudeCode && progress.link?.url == TalkServer.link)
        await fixture.server.answer(.role, ["研究をしている"])
        await waiting.refresh()
        waiting.saw(2)

        let store = fixture.store()
        let talking = IntroductionTalk(store: store)
        await talking.refresh()
        guard case .open(let kept, let introduction) = talking.stage else { Issue.record("会話に戻らない"); return }
        #expect(kept.shown == 2)
        #expect(introduction?.items.map(\.text) == ["研究をしている"])
        #expect(await fixture.server.bodies("POST", "/introductions").count == 1)
    }

    @Test func handoffSurvivesReopeningAndDistinguishesAddingClaudeFromTalking() async throws {
        let fixture = try TalkFixture()
        let talk = IntroductionTalk(store: fixture.store())
        await talk.connect(.claude)
        let id = try #require(talk.introduction?.id)
        #expect(await fixture.server.bodies("POST", "/links") == [#"{"client":"claude"}"#])
        #expect(try fixture.database.introductionProgress()?.handoff.completed == 0)
        talk.copied(for: id)
        let reopened = IntroductionTalk(store: fixture.store())
        guard case .open(let saved, nil) = reopened.stage else { Issue.record("コピーした手順を復元できない"); return }
        #expect(saved.entry == .claude && saved.handoff.completed == 1 && saved.link != nil)
        await reopened.refresh()
        #expect(try fixture.database.introductionProgress()?.handoff == .copied)
        await fixture.server.activateLink()
        await reopened.refresh()
        guard case .open(let connected, let reply) = reopened.stage else { Issue.record("接続が見つからない"); return }
        #expect(connected.handoff == .connected && reply?.phase == .waiting)
        #expect(connected.link == nil && connected.handoff.completed == 2)
        let route = connected.entry.handoff(link: connected.link, state: connected.handoff)
        #expect(route.steps[connected.handoff.completed] == "新しい会話に貼って送る")
        #expect(route.url == nil)
        #expect(route.text == AgentHandoff.request(for: .claude, first: true))
        await fixture.server.answer(.role, [])
        await reopened.refresh()
        #expect(reopened.introduction?.phase == .talking)
    }

    @Test func aLateWaitingReplyDoesNotReplaceTheConversationAfterReturning() async throws {
        let fixture = try TalkFixture()
        let talk = IntroductionTalk(store: fixture.store())
        await talk.connect(.muse)
        talk.copied(for: fixture.server.introduction)
        await fixture.server.before("GET") {
            await fixture.server.answer(.role, [])
            await talk.refresh()
        }
        await talk.refresh()
        #expect(talk.introduction?.phase == .talking)
        #expect(try fixture.database.introductionProgress()?.link == nil)
    }

    @Test func anAppThatCannotOpenKeepsTheCopyAndTheNextStep() async throws {
        let fixture = try TalkFixture()
        let talk = IntroductionTalk(store: fixture.store())
        await talk.connect(.grokBot)
        let id = try #require(talk.introduction?.id)
        talk.copied(for: id)
        talk.copied(for: id, openFailed: true)
        let progress = try #require(try fixture.database.introductionProgress())
        #expect(progress.handoff == .openFailed && progress.handoff.completed == 1)
        #expect(progress.link != nil && progress.entry == .grokBot)
    }

    @Test func anUnusedExpiredLinkCanBeReissuedForTheSameApp() async throws {
        let fixture = try TalkFixture()
        let connection = fixture.server.connection
        let link = AgentLink(connectionId: connection, url: TalkServer.link, expiresAt: .distantPast)
        try fixture.database.save(.init(introduction: fixture.server.introduction, connection: connection,
                                        entry: .dot, link: link, followUp: false))
        let talk = IntroductionTalk(store: fixture.store())
        await fixture.server.refuse("GET", with: 404)
        await talk.refresh()
        #expect(try fixture.database.introductionProgress()?.handoff == .expired)
        #expect(try fixture.database.introductionProgress()?.link == nil)
        await talk.renewLink()
        #expect(await fixture.server.bodies("POST", "/links") == [#"{"client":"dot"}"#])
        #expect(try fixture.database.introductionProgress()?.handoff == .ready)
    }

    @Test func aRemovedFactIsNotRestoredByReadingAgain() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = IntroductionTalk(store: store)
        await talk.connect(.codex)
        await fixture.server.answer(.role, ["研究をしている"])
        await talk.refresh()
        talk.answer(talk.introduction?.pending ?? [], accept: true)
        await talk.waitForChoices()
        let fact = try #require(try store.memory.facts().first)
        try store.memory.forgetFact(fact.id)
        await IntroductionTalk(store: store).refresh()
        #expect(try store.memory.facts().isEmpty)
    }

    @Test func asksEveryAgentTheSameEightQuestionsEvenAfterAnotherAnswered() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = IntroductionTalk(store: store)
        await talk.connect(.codex)
        for question in [Introduction.Question.role, .people, .rhythm] { await fixture.server.answer(question, ["\(question.rawValue)の答え"]) }
        await talk.refresh()
        talk.answer(talk.introduction?.pending ?? [], accept: true)
        await talk.waitForChoices()
        #expect(try store.memory.facts().map(\.question) == [.role, .people, .rhythm])
        await talk.close()
        await talk.connect(.claude)
        let started: [Started] = try decoded(await fixture.server.bodies("POST", "/introductions"))
        #expect(started.map(\.questions) == Array(repeating: [.role, .projects, .people, .tasks, .routine, .rhythm, .blockers, .tools], count: 2))
        #expect(started.allSatisfy { $0.followUp == nil })
    }

    @Test func aFailedChoiceReturnsToThePersonInsteadOfBeingSentAgain() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = IntroductionTalk(store: store)
        await talk.connect(.codex)
        await fixture.server.answer(.projects, ["図をまとめる", "動画を作る"], then: .review)
        await talk.refresh()
        await fixture.server.refuse("PATCH", with: 503)
        talk.answer(talk.introduction?.pending ?? [], accept: true)
        await talk.waitForChoices()
        #expect(talk.trouble == .interrupted)
        #expect(talk.choices.isEmpty && talk.unanswered == 2)
        #expect(await fixture.server.bodies("PATCH").count == 1)
        #expect(try store.memory.facts().isEmpty)
        await fixture.server.refuse("PATCH", with: nil)
        talk.answer(talk.introduction?.pending ?? [], accept: true)
        await talk.waitForChoices()
        #expect(talk.trouble == nil)
        #expect(try store.memory.facts().count == 2)
    }

    @Test func aReadThatStartedBeforeAChoiceDoesNotUndoIt() async throws {
        let fixture = try TalkFixture()
        let talk = IntroductionTalk(store: fixture.store())
        await talk.connect(.codex)
        await fixture.server.answer(.role, ["研究をしている"], then: .review)
        await talk.refresh()
        await fixture.server.before("GET") {
            talk.answer(talk.introduction?.pending ?? [], accept: true)
            await talk.waitForChoices()
        }
        await talk.refresh()
        #expect(talk.introduction?.phase == .done)
        #expect(talk.unanswered == 0)
    }

    @Test func anExpiredTalkGoesBackToChoosing() async throws {
        let fixture = try TalkFixture()
        let talk = IntroductionTalk(store: fixture.store())
        await talk.connect(.codex)
        await fixture.server.refuse("GET", with: 404)
        await talk.refresh()
        #expect(talk.stage == .choosing)
        #expect(talk.trouble == .expired)
        #expect(try fixture.database.introductionProgress() == nil)
    }

    @Test func tooManyLinksAskThePersonToWait() async throws {
        let fixture = try TalkFixture()
        let talk = IntroductionTalk(store: fixture.store())
        await fixture.server.refuse("POST", with: 429)
        await talk.connect(.codex)
        #expect(talk.stage == .choosing)
        #expect(talk.trouble == .crowded)
    }

    @Test func refusesAnAddressOutsideThisServer() async throws {
        let fixture = try TalkFixture()
        await fixture.server.issue("https://other.invalid/mcp")
        let talk = IntroductionTalk(store: fixture.store())
        await talk.connect(.codex)
        #expect(talk.stage == .choosing)
        #expect(talk.trouble == .unreadable)
        #expect(await fixture.server.bodies("POST", "/introductions").isEmpty)
    }

    @Test func withdrawingConsentForgetsTheTalk() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        await store.introduction.connect(.codex)
        #expect(!store.introduction.canChoose)
        store.profile?.aiConsentAt = nil
        #expect(store.introduction.stage == .choosing)
        #expect(!store.introduction.allowed)
        #expect(try fixture.database.introductionProgress() == nil)
    }

    @Test func asksAConnectedAgentOnceADayUntilItHasAnsweredEverything() async throws {
        let name = "talk.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let fixture = try TalkFixture(database: LocalDatabase(path: nil, owner: UUID()))
        let store = fixture.store()
        let now = Date.now
        let talk = IntroductionTalk(store: store, defaults: defaults)
        await talk.askUnheard(now: now)
        #expect(talk.canChoose && talk.unanswered == 0)
        #expect(!IntroductionTalk(store: store, defaults: defaults).reopens())
        await talk.close()
        await talk.askUnheard(now: now.addingTimeInterval(3600))
        #expect(talk.stage == .choosing)
        await talk.askUnheard(now: now.addingTimeInterval(IntroductionTalk.followUpInterval))
        let started: [Started] = try decoded(await fixture.server.bodies("POST", "/introductions"))
        #expect(started.map(\.followUp) == [true, true])
        #expect(started.allSatisfy { $0.questions == Introduction.Question.allCases })
        await fixture.server.answer(.role, ["研究をしている"])
        await talk.refresh()
        #expect(!talk.canChoose && talk.unanswered == 1)

        for question in Introduction.Question.allCases.dropFirst() {
            await fixture.server.answer(question, [], then: question == .tools ? .review : .talking)
        }
        await talk.refresh()
        await talk.close()
        await talk.askUnheard(now: now.addingTimeInterval(IntroductionTalk.followUpInterval * 2))
        #expect(talk.stage == .choosing)
        #expect(await fixture.server.bodies("POST", "/introductions").count == 2)
    }
}
