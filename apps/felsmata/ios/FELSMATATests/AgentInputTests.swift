import Foundation
import Testing
@testable import FELSMATA

/// AI から届いた物を、確認を待たずに使う動きと、外す動き。
@MainActor
struct AgentInputTests {
    private func reply(_ id: UUID) -> String { "POST /v1/context/\(id.uuidString.lowercased())/reply" }

    /// 見本の候補は今届いた物。設定を今より前から入にした状態で読み直す。
    private func receiving(_ server: ContextServer, since: Date = .now.addingTimeInterval(-60)) async throws -> Store {
        let store = try await server.store()
        store.profile?.agentInputSince = Timestamp.format(since)
        await store.refreshContext()
        return store
    }

    @Test func whatTheUserSaidIsUsedWithoutATapAndGuessesStillWait() async throws {
        let server = ContextServer()
        let store = try await receiving(server)
        #expect(store.intake.pending.map(\.statement) == ["資料は見出しを決めてから書く"])
        #expect(Set(store.intake.inUse.map(\.statement)) == ["火曜と木曜の夜はバイト", "歯医者"])
        #expect(Set(store.lifeBlocks.map(\.name)) == ["火曜と木曜の夜はバイト", "歯医者"])
        #expect(try store.database.lifeBlocks().count == 2)
    }

    @Test func tasksTheAgentFoundJoinThePlanAndOtherCandidatesStay() async throws {
        let store = try await receiving(ContextServer())
        #expect(store.tasks.contains { $0.title == "研究室の資料を確認する" })
        #expect(store.inbox.map(\.title) == ["ミーティングの日程を返信する"])
    }

    @Test func nothingIsUsedWhenOffOrWhenItArrivedBeforeTheSetting() async throws {
        let off = try await ContextServer().store()
        let late = try await receiving(ContextServer(), since: .now.addingTimeInterval(3600))
        for store in [off, late] {
            #expect(store.intake.pending.count == 3)
            #expect(store.lifeBlocks.isEmpty)
            #expect(store.inbox.count == 2)
        }
    }

    @Test func removingAnItemFreesTheTimeAndItDoesNotComeBack() async throws {
        let server = ContextServer()
        let store = try await receiving(server)
        let routine = try #require(store.intake.inUse.first { $0.kind == .routine })
        await store.reply(to: routine, accept: false)
        #expect(!store.lifeBlocks.contains { $0.id == routine.id })
        await store.refreshContext()
        #expect(!store.intake.inUse.contains { $0.id == routine.id })
        #expect(!store.intake.pending.contains { $0.id == routine.id })
        #expect(!store.lifeBlocks.contains { $0.id == routine.id })
    }

    @Test func deletingTheTimeInSettingsIsNotUndoneByTheNextLoad() async throws {
        let store = try await receiving(ContextServer())
        let routine = try #require(store.intake.inUse.first { $0.kind == .routine })
        await (try store.removeLifeBlock(id: routine.id)).value
        await store.refreshContext()
        #expect(!store.lifeBlocks.contains { $0.id == routine.id })
    }

    @Test func aFailedReplyIsRetriedOnTheNextLoad() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try #require(store.intake.pending.first { $0.kind == .routine })
        store.profile?.agentInputSince = Timestamp.format(.now.addingTimeInterval(-60))
        await server.fail(reply(routine.id))
        await store.refreshContext()
        #expect(store.intake.pending.contains(routine))
        #expect(store.intake.inUse.contains { $0.kind == .commitment })
        await server.recover()
        await store.refreshContext()
        #expect(!store.intake.pending.contains(routine))
        #expect(store.lifeBlocks.count(where: { $0.id == routine.id }) == 1)
    }

    @Test func theSettingReachesTheServerAndComesBack() async throws {
        let server = ContextServer()
        let store = try await server.store()
        try await store.update(ProfilePatch(usesAgentInput: true))
        #expect(store.profile?.agentInputSince != nil)
        try await store.update(ProfilePatch(usesAgentInput: false))
        #expect(store.profile?.agentInputSince == nil)
        let sent = try JSONSerialization.jsonObject(with: APIClient.encoder.encode(ProfilePatch(usesAgentInput: false))) as? [String: Bool]
        #expect(sent == ["usesAgentInput": false])
    }

    @Test func spokenAnswersAreSentInOrderByNumber() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let items = store.intake.pending
        let session = CallSession(kind: .manual, store: store)
        session.interview = items
        func say(_ number: Int, _ correct: Bool) -> CallToolReply {
            session.handleTool(name: "confirm_context", parameters: Data(#"{"number":\#(number),"correct":\#(correct)}"#.utf8))
        }
        #expect(say(1, true) == CallToolReply(text: "受け取った"))
        #expect(say(2, false) == CallToolReply(text: "受け取った"))
        for number in [0, 4, -1] { #expect(say(number, true).isError) }
        #expect(session.handleTool(name: "confirm_context", parameters: Data("{}".utf8)).isError)
        await session.confirming?.value
        #expect(store.intake.pending == [items[2]])
        #expect(store.intake.inUse.map(\.id) == [items[0].id])
        #expect(store.lifeBlocks.map(\.id) == [items[0].id])
    }
}
