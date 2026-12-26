import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct ContextReplyTests {
    private func row(_ kind: String, _ structured: ContextItemDTO.Structured? = nil, basis: String = "user_said",
                     status: String = "pending") -> ContextItemDTO {
        ContextItemDTO(id: UUID(), kind: kind, statement: "候補", basis: basis, structured: structured, status: status)
    }

    private func path(_ item: ContextItem) -> String { "POST /v1/context/\(item.id.uuidString.lowercased())/reply" }

    private func accepted(_ bodies: [Data]) throws -> [Bool] {
        try bodies.map { try APIClient.decoder.decode(ContextReplyInput.self, from: $0).accept }
    }

    private func times(_ bodies: [Data]) throws -> [ContextItemDTO.Structured?] {
        try bodies.map { try APIClient.decoder.decode(ContextReplyInput.self, from: $0).structured }
    }

    /// 時刻の書かれていない予定を1件渡して、確認待ちにする。
    private func untimed(_ text: String, in store: Store) async throws -> ContextItem {
        store.intake.paste.text = text
        await store.submitIntake(.paste)
        return try #require(store.intake.pending.last { $0.statement == text })
    }

    private func item(_ kind: ContextItem.Kind, in store: Store) throws -> ContextItem {
        try #require(store.intake.pending.first { $0.kind == kind })
    }

    @Test func aRoutineReachesThePlanOnlyAfterYes() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try item(.routine, in: store)
        #expect(store.lifeBlocks.isEmpty)
        #expect(store.dayInput().future?.busy.isEmpty == true)
        let plans = await server.bodies("POST /v1/plan/today").count

        await store.reply(to: routine, accept: true)
        #expect(store.lifeBlocks == [LifeBlock(id: routine.id, kind: .other, name: "火曜と木曜の夜はバイト",
                                               blocksCalls: false,
                                               schedule: .weekly(weekdays: [3, 5], startMinute: 1080, endMinute: 1320))])
        #expect(try store.database.lifeBlocks() == store.lifeBlocks)
        #expect(!store.intake.pending.contains(routine))
        #expect(await server.bodies("POST /v1/plan/today").count > plans)
        #expect(try accepted(await server.bodies(path(routine))) == [true])
        #expect(try times(await server.bodies(path(routine))) == [nil])
        let planned = store.dayInput()
        #expect(planned.events.contains { $0.noTaskOnly == true } || planned.future?.busy.isEmpty == false)
        await store.refreshContext()
        #expect(store.intake.pending.count == 2)
    }

    @Test func aRejectedRoutineNeverTouchesThePhone() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try item(.routine, in: store)
        await store.reply(to: routine, accept: false)
        #expect(store.lifeBlocks.isEmpty)
        #expect(!store.intake.pending.contains(routine))
        #expect(try accepted(await server.bodies(path(routine))) == [false])
    }

    @Test func retryingAfterTheServerMissedTheYesKeepsOneBlock() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try item(.routine, in: store)
        await server.fail(path(routine))
        await store.reply(to: routine, accept: true)
        #expect(store.intake.failedReply == routine.id)
        #expect(store.intake.pending.contains(routine))
        #expect(store.lifeBlocks.map(\.id) == [routine.id])

        await server.recover()
        await store.reply(to: routine, accept: true)
        #expect(store.intake.failedReply == nil)
        #expect(!store.intake.pending.contains(routine))
        #expect(try store.database.lifeBlocks().map(\.id) == [routine.id])
    }

    @Test func anUnsentYesIsDeliveredOnTheNextLoadWithoutAskingAgain() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try item(.routine, in: store)
        await server.fail(path(routine))
        await store.reply(to: routine, accept: true)
        await server.recover()

        let reopened = Store(api: store.api, database: store.database, sources: store.sources)
        await reopened.load()
        #expect(!reopened.intake.pending.contains(routine))
        #expect(reopened.intake.pending.count == 2)
        #expect(try accepted(await server.bodies(path(routine))) == [true, true])
        #expect(reopened.lifeBlocks.map(\.id) == [routine.id])
    }

    @Test func changingTheAnswerAfterAFailureRemovesTheBlock() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try item(.routine, in: store)
        await server.fail(path(routine))
        await store.reply(to: routine, accept: true)
        await server.recover()
        await store.reply(to: routine, accept: false)
        #expect(store.lifeBlocks.isEmpty)
        #expect(try store.database.lifeBlocks().isEmpty)
        #expect(try accepted(await server.bodies(path(routine))) == [true, false])
    }

    @Test func aBlockThePhoneCouldNotSaveIsNotReportedAsAccepted() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try item(.routine, in: store)
        try await store.database.queue.write { try $0.drop(table: LifeBlock.databaseTableName) }
        await store.reply(to: routine, accept: true)
        #expect(await server.bodies(path(routine)).isEmpty)
        #expect(store.intake.failedReply == routine.id)
        #expect(store.intake.pending.contains(routine))
    }

    @Test func aCommitmentAlreadyOnTheCalendarIsNotDoubled() async throws {
        let server = ContextServer()
        let probe = try await server.store()
        guard case let .once(start, end) = try item(.commitment, in: probe).block?.schedule else {
            Issue.record("一度きりの予定に時間がない")
            return
        }
        #expect(end == start.addingTimeInterval(7200))
        let store = try await server.store(events: [BusyInterval(start: start, end: end, title: "歯医者")])
        let commitment = try item(.commitment, in: store)
        await store.reply(to: commitment, accept: true)
        #expect(store.lifeBlocks.isEmpty)
        #expect(!store.intake.pending.contains(commitment))
        #expect(try accepted(await server.bodies(path(commitment))) == [true])
    }

    @Test func onlyReadablePendingItemsAreAsked() {
        let weekly = ContextItemDTO.Structured(weekdays: [2], startMinute: 540, endMinute: 600)
        #expect(ContextItem(row("routine", weekly)) != nil)
        #expect(ContextItem(row("routine", weekly, status: "accepted")) == nil)
        #expect(ContextItem(row("health")) == nil)
        #expect(ContextItem(row("project"))?.isInferred == false)
        #expect(ContextItem(row("project", basis: "inferred"))?.isInferred == true)
        #expect(ContextItem(row("project", basis: "unknown"))?.isInferred == true)
        #expect(ContextItem(row("routine", weekly))?.block?.blocksCalls == false)
        #expect(ContextItem(row("routine", .init(weekdays: [2], startMinute: 540, endMinute: 600, blocksCalls: true)))?.block?.blocksCalls == true)
    }

    @Test func onlyEventsWithoutAUsableTimeAskForOne() {
        #expect(ContextItem(row("routine"))?.needsTime == true)
        #expect(ContextItem(row("commitment"))?.needsTime == true)
        #expect(ContextItem(row("routine", .init(weekdays: [8], startMinute: 540, endMinute: 600)))?.needsTime == true)
        #expect(ContextItem(row("commitment", .init(start: .now, end: .now.addingTimeInterval(-60))))?.needsTime == true)
        #expect(ContextItem(row("commitment", .init(start: .now)))?.needsTime == false)
        #expect(ContextItem(row("project"))?.needsTime == false)
    }

    @Test func aTimeTheUserAddsReachesThePhoneAndTheServer() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let routine = try await untimed("毎週ゼミがある", in: store)
        #expect(routine.proposedBlock().isValid == false)
        let weekly = LifeBlock(id: routine.id, kind: .other, name: routine.statement, blocksCalls: false,
                               schedule: .weekly(weekdays: [5, 2], startMinute: 780, endMinute: 870))
        await store.reply(to: routine, accept: true, time: weekly)
        #expect(store.lifeBlocks == [weekly])
        #expect(!store.intake.pending.contains(routine))
        #expect(try times(await server.bodies(path(routine)))
            == [.init(weekdays: [2, 5], startMinute: 780, endMinute: 870, blocksCalls: false)])
        await store.refreshContext()
        #expect(!store.intake.pending.contains(routine))
    }

    @Test func theStatedDateIsOfferedWhenAskingForATime() throws {
        let now = try #require(Timestamp.parse("2026-12-23T10:20:00+09:00"))
        func proposed(_ statement: String) throws -> LifeBlock.Schedule {
            let row = ContextItemDTO(id: UUID(), kind: "commitment", statement: statement, basis: "user_said", status: "pending")
            return try #require(ContextItem(row)).proposedBlock(now: now).schedule
        }
        func once(_ start: String) throws -> LifeBlock.Schedule {
            let start = try #require(Timestamp.parse(start))
            return .once(start: start, end: start.addingTimeInterval(7200))
        }
        #expect(try proposed("12月25日 忘年会") == once("2026-12-25T09:00:00+09:00"))
        #expect(try proposed("1月10日 中間発表") == once("2027-01-10T09:00:00+09:00"))
        #expect(try proposed("忘年会") == once("2026-12-23T11:00:00+09:00"))
    }

    @Test func anEventWithoutATimeCanBeRejected() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let party = try await untimed("12月25日 忘年会", in: store)
        await store.reply(to: party, accept: false)
        #expect(store.lifeBlocks.isEmpty)
        #expect(!store.intake.pending.contains(party))
        #expect(try times(await server.bodies(path(party))) == [nil])
    }

    @Test func anAddedTimeSurvivesAMissedReplyAndCanBeCorrected() async throws {
        let server = ContextServer()
        let store = try await server.store()
        let party = try await untimed("12月25日 忘年会", in: store)
        var time = party.proposedBlock()
        await server.fail(path(party))
        await store.reply(to: party, accept: true, time: time)
        #expect(store.intake.failedReply == party.id)
        #expect(store.placedBlock(for: party) == time)
        guard case let .once(start, end) = time.schedule else {
            Issue.record("一度きりの予定にならない")
            return
        }
        time.schedule = .once(start: start.addingTimeInterval(3600), end: end.addingTimeInterval(3600))
        await store.reply(to: party, accept: true, time: time)
        #expect(store.lifeBlocks == [time])
        await server.recover()

        let reopened = Store(api: store.api, database: store.database, sources: store.sources)
        await reopened.load()
        #expect(!reopened.intake.pending.contains(party))
        #expect(reopened.lifeBlocks == [time])
        #expect(try times(await server.bodies(path(party))).last
            == .init(start: start.addingTimeInterval(3600), end: end.addingTimeInterval(3600)))
        await reopened.refreshContext()
        #expect(!reopened.intake.pending.contains(party))
    }

    @Test func oneBrokenTimeDoesNotHideTheOtherItems() throws {
        let rows = [#""structured":{"start":"いつか","end":null}"#, #""structured":{"start":"2026-12-26T18:00:00+09:00","end":null}"#,
                    #""structured":{"weekdays":"火"}"#].enumerated().map { index, structured in
            #"{"id":"\#(UUID())","kind":"commitment","statement":"候補\#(index)","basis":"user_said","source_label":"AI","status":"pending",\#(structured)}"#
        }
        let data = Data(#"{"pending":[\#(rows.joined(separator: ","))],"accepted":[]}"#.utf8)
        let items = try APIClient.decoder.decode(ContextResponse.self, from: data).pending.compactMap(ContextItem.init)
        #expect(items.map(\.statement) == ["候補0", "候補1", "候補2"])
        #expect(items.map(\.needsTime) == [true, false, true])
        #expect(items.first?.sourceLabel == "AI")
    }

    @Test(arguments: [true, false])
    func conflictReadsAgainWithoutReplayingAnAnswerOrKeepingAnError(accept: Bool) async throws {
        let server = ContextServer()
        let store = try await server.store()
        let item = try item(.workStyle, in: store)
        let reads = await server.bodies("GET /v1/context").count
        await server.fail(path(item), status: 409)
        await store.reply(to: item, accept: accept)
        #expect(await server.bodies("GET /v1/context").count == reads + 1)
        #expect(try accepted(await server.bodies(path(item))) == [accept])
        #expect(store.intake.failedReply == nil && store.intake.replying == nil)
        #expect(store.confirmations.context.contains(item))
    }

    @Test(arguments: [200, 409, 502])
    func aRoutineIsReplacedOnlyAfterServerAcceptance(status: Int) async throws {
        let index = try #require(SampleData.store())
        let old = LifeBlock(kind: .other, name: "火曜は練習", blocksCalls: false,
                            schedule: .weekly(weekdays: [3], startMinute: 1080, endMinute: 1200))
        let id = UUID()
        let question = "「火曜は練習」を「木曜は練習」に更新しますか？"
        let change = MemoryReplacement(target: .context, id: old.id, before: old.name, relation: "refines")
        let row = ContextItemDTO(id: id, kind: "routine", statement: "木曜は練習", basis: "user_said", evidence: question,
                                 structured: .init(weekdays: [5], startMinute: 1080, endMinute: 1200),
                                 status: "pending", replacement: change, question: question)
        let pending = try APIClient.encoder.encode(ContextResponse(pending: [row]))
        var accepted = row
        accepted.status = "accepted"
        let reply = try APIClient.encoder.encode(accepted)
        var api = index.api
        let fallback = api.transport
        api.transport = { request in
            let url = try #require(request.url)
            guard url.path.hasPrefix("/v1/context") else { return try await fallback(request) }
            let reading = request.httpMethod == "GET"
            let response = try #require(HTTPURLResponse(url: url, statusCode: reading ? 200 : status,
                                                       httpVersion: nil, headerFields: nil))
            return (reading ? pending : reply, response)
        }
        let store = Store(api: api, database: index.database, sources: index.sources)
        try store.database.save(old)
        await store.load()
        let item = try #require(store.confirmations.context.first)
        #expect(item.statement == row.statement && item.question == question && item.evidence == nil)
        await store.reply(to: item, accept: true)
        let updated = try #require(item.block)
        #expect(updated.name == row.statement && updated.id == row.id)
        #expect(store.lifeBlocks == [status == 200 ? updated : old])
        #expect(try store.database.lifeBlocks() == store.lifeBlocks)
        #expect(store.intake.failedReply == (status == 502 ? item.id : nil))
    }
}
