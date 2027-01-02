import Foundation
import Testing
@testable import FELSMATA

struct CallSlotToolsTests {
    private func response(withSlots: Bool) throws -> CallStartResponse {
        let slots = """
        "slotContext": {
          "timeZone": "Asia/Tokyo",
          "days": [{
            "start": "2026-12-12T04:00:00+09:00", "end": "2026-12-13T04:00:00+09:00",
            "bedtimeAt": "2026-12-13T01:15:00+09:00", "remainingFocusBlocks": 2, "blockMinutes": 25, "breakMinutes": 5,
            "free": [
              {"start":"2026-12-12T14:00:00+09:00","end":"2026-12-12T15:00:00+09:00"},
              {"start":"2026-12-12T15:10:00+09:00","end":"2026-12-12T16:00:00+09:00"},
              {"start":"2026-12-12T17:00:00+09:00","end":"2026-12-12T17:30:00+09:00"},
              {"start":"2026-12-12T18:00:00+09:00","end":"2026-12-12T19:00:00+09:00"},
              {"start":"2026-12-12T19:30:00+09:00","end":"2026-12-12T20:00:00+09:00"},
              {"start":"2026-12-12T23:35:00+09:00","end":"2026-12-13T00:15:00+09:00"}
            ],
            "focus": [{"start":"2026-12-12T19:00:00+09:00","end":"2026-12-12T19:25:00+09:00"}],
            "busy": [
              {"start":"2026-12-12T16:00:00+09:00","end":"2026-12-12T17:00:00+09:00","noTaskOnly":false},
              {"start":"2026-12-12T17:30:00+09:00","end":"2026-12-12T18:00:00+09:00","noTaskOnly":true}
            ]
          }]
        },
        """
        let body = """
        {\(withSlots ? slots : "") "callId":"\(UUID().uuidString)", "conversationToken":"", "variables":{}}
        """
        return try APIClient.decoder.decode(CallStartResponse.self, from: Data(body.utf8))
    }

    private struct Fixture {
        var context: CallSlotContext
        var now: Date
        var reserved: [(time: String, rest: Bool)] = []

        func run(_ name: String, _ json: String) -> CallToolReply {
            var tools = CallSlotTools(context: context)
            for item in reserved { tools.reserve(start: item.time, rest: item.rest) }
            return tools.reply(name: name, parameters: Data(json.utf8), now: now)
        }

        func check(_ time: String, minutes: Int = 25) -> String {
            let start = time.count == 5 ? "2026-12-12 " + time : time
            return run("check_slot", #"{"start":"\#(start)","minutes":\#(minutes)}"#).text
        }

        func verifyCandidates(_ result: String, minutes: Int = 25) throws {
            let text = try #require(result.components(separatedBy: "候補: ").dropFirst().first)
            let candidates = text.components(separatedBy: "、")
            #expect((1...3).contains(candidates.count))
            #expect(Set(candidates).count == candidates.count)
            for time in candidates {
                #expect(check(time, minutes: minutes) == "置ける")
            }
        }
    }

    private func fixture() throws -> Fixture {
        let context = try #require(response(withSlots: true).slotContext)
        let now = try #require(Timestamp.parse("2026-12-12T14:00:20+09:00"))
        return Fixture(context: context, now: now)
    }

    @Test func acceptsOnlyTheRequestedLengthWithinOneWindow() throws {
        let f = try fixture()
        #expect(f.run("check_slot", #"{"start":"2026-12-12 15:35"}"#) == CallToolReply(text: "置ける"))
        #expect(f.check("15:36").contains("予定と重なる"))
        #expect(f.check("15:36", minutes: 24) == "置ける")
        #expect(f.check("15:51", minutes: 10).contains("予定と重なる"))
        #expect(f.check("18:00", minutes: 50) == "置ける")
        #expect(f.check("18:11", minutes: 50).contains("すでに置いた集中と重なる"))
        #expect(f.check("18:00", minutes: 51).contains("今日置けるのはあと50分。候補なし"))
        #expect(f.run("find_slots", #"{"after":"2026-12-12 15:00","minutes":50}"#).text == "候補: 15:10、18:00")
        #expect(f.run("find_slots", #"{"minutes":51}"#).text == "置ける候補なし")
        #expect(f.check("14:50").contains("作業を置かない時間"))
        #expect(f.check("17:00") == "置ける")
        #expect(f.check("19:25").contains("置けない"))
        #expect(f.check("19:30") == "置ける")
    }

    @Test func alternativesAreNearAndAlwaysFit() throws {
        let f = try fixture()
        for (time, reason) in [("14:00", "過ぎた時刻"), ("16:00", "16:00-17:00 の予定と重なる"),
                               ("17:10", "作業を置かない時間"), ("19:00", "集中と重なる"), ("2026-12-13 01:00", "就寝を過ぎる")] {
            let result = f.check(time)
            #expect(result.hasPrefix("置けない"))
            #expect(result.contains(reason))
            try f.verifyCandidates(result)
        }
        #expect(f.check("16:00").hasSuffix("15:35、17:00、14:35"))
        try f.verifyCandidates(f.check("17:20", minutes: 15), minutes: 15)
    }

    @Test func findSlotsHonorsAfterOrTheCurrentMinuteInChronologicalOrder() throws {
        let f = try fixture()
        let result = f.run("find_slots", #"{"after":"2026-12-12 15:15"}"#)
        #expect(result == CallToolReply(text: "候補: 15:15、17:00、18:00"))
        try f.verifyCandidates(result.text)
        let fromNow = f.run("find_slots", "{}")
        #expect(fromNow.text == "候補: 14:01、14:31、15:10")
        #expect(f.run("find_slots", #"{"after":"2026-12-12 10:00"}"#) == fromNow)
        try f.verifyCandidates(fromNow.text)
        #expect(f.run("find_slots", #"{"after":"2026-12-13 00:00"}"#) == CallToolReply(text: "置ける候補なし"))
    }

    @Test func afterMidnightBelongsToTheSamePlanUntilBedtime() throws {
        let f = try fixture()
        #expect(f.check("23:50") == "置ける")
        #expect(f.check("23:51").contains("置けない"))
        let nearMidnight = f.run("find_slots", #"{"after":"2026-12-13 00:00","minutes":15}"#)
        #expect(nearMidnight.text == "候補: 2026-12-13 00:00")
        try f.verifyCandidates(nearMidnight.text, minutes: 15)
        #expect(f.check("2026-12-13 01:15").contains("就寝を過ぎる"))
        #expect(f.check("2026-12-13 14:00").contains("未確認"))
    }

    @Test func capAppliesOnlyToThePlanDayAndDoesNotHideTomorrow() throws {
        var f = try fixture()
        f.context.days[0].remainingFocusBlocks = 0
        #expect(f.check("15:10") == "置けない: 今日の上限に達している。候補なし")
        #expect(f.run("find_slots", "{}").text == "置ける候補なし")
        let start = try #require(Timestamp.parse("2026-12-13T09:00:00+09:00"))
        let end = start.addingTimeInterval(25 * 60)
        let dayStart = f.context.days[0].end
        f.context.days.append(.init(start: dayStart, end: dayStart.addingTimeInterval(86400), bedtimeAt: end,
                                    free: [.init(start: start, end: end)], focus: [], busy: [],
                                    remainingFocusBlocks: 1, blockMinutes: 25, breakMinutes: 5))
        let result = f.check("15:10")
        #expect(result.hasSuffix("近い候補: 2026-12-13 09:00"))
        try f.verifyCandidates(result)
        #expect(f.run("find_slots", "{}").text == "候補: 2026-12-13 09:00")
    }

    @Test func agreedPlanReservesBreakAndNeverDoubleCountsAnExistingFocus() throws {
        var f = try fixture()
        f.reserved = [("2026-12-12 19:00", false), ("2026-12-12 18:00", false)]
        #expect(f.check("18:00").contains("集中と重なる"))
        #expect(f.check("18:25").contains("置けない"))
        #expect(f.check("18:30") == "置ける")
        let after = f.run("find_slots", #"{"after":"2026-12-12 18:00"}"#)
        #expect(after.text.hasPrefix("候補: 18:30"))
        try f.verifyCandidates(after.text)
        f.reserved.append(("2026-12-12 15:10", true))
        #expect(f.check("15:10").contains("置けない"))
        #expect(f.check("15:30") == "置ける")
        f.reserved.append(("2026-12-12 18:30", false))
        #expect(f.check("15:10").contains("今日の上限"))
    }

    @Test func aLongerActionKeepsItsWholeLengthOnceAgreed() throws {
        let f = try fixture()
        var context = f.context
        context.days[0].remainingFocusBlocks = 6
        var tools = CallSlotTools(context: context)
        func ask(_ name: String, _ json: String) -> String {
            tools.reply(name: name, parameters: Data(json.utf8), now: f.now).text
        }
        #expect(ask("check_slot", #"{"start":"2026-12-12 18:00","minutes":50}"#) == "置ける")
        tools.reserve(start: "2026-12-12 18:00", rest: false)
        #expect(ask("check_slot", #"{"start":"2026-12-12 18:30"}"#).contains("集中と重なる"))
        #expect(ask("find_slots", #"{"after":"2026-12-12 15:00","minutes":50}"#) == "候補: 15:10")
        tools.reserve(start: "2026-12-12 15:10", rest: false)
        #expect(ask("check_slot", #"{"start":"2026-12-12 15:35"}"#).contains("集中と重なる"))
        #expect(ask("find_slots", #"{"minutes":51}"#) == "置ける候補なし")
    }

    @Test func invalidArgumentsAndOlderServerAreErrorsWithoutEchoingTheInput() throws {
        let f = try fixture()
        for json in ["{}", "null", "[]", "invalid", #"{"start":1}"#, #"{"start":"2026-02-31 09:00"}"#,
                     #"{"start":"2026-12-12 9:00"}"#, #"{"start":"2026-12-12 24:00"}"#,
                     #"{"start":"2026-12-12 15:10","minutes":0}"#, #"{"start":"2026-12-12 15:10","minutes":181}"#, #"{"start":"2026-12-12 15:10","minutes":"25"}"#] {
            #expect(f.run("check_slot", json) == CallToolReply(text: "日時か分数が正しくない", isError: true))
        }
        for json in [#"{"after":"invalid"}"#, #"{"minutes":-1}"#, #"{"minutes":1.5}"#, #"{"after":false}"#,
                     #"{"after":null}"#, #"{"minutes":null}"#, #"{"start":"2026-12-12 18:00"}"#] {
            #expect(f.run("find_slots", json).isError)
        }
        let old = try response(withSlots: false)
        #expect(old.slotContext == nil)
        for name in ["check_slot", "find_slots"] {
            var tools = CallSlotTools(context: old.slotContext)
            let reply = tools.reply(name: name, parameters: Data("{}".utf8), now: f.now)
            #expect(reply == CallToolReply(text: "空き時間を確認できない", isError: true))
        }
    }

    @MainActor @Test func sessionProcessesEachIDOnceAndKeepsNotesInCallOrder() async throws {
        let f = try fixture()
        let session = CallSession(kind: .manual, store: try #require(SampleData.store()))
        let args = #"{"start":"2026-12-12 18:00"}"#
        var replies: [CallToolReply] = []
        var completed: [String] = []
        func receive(_ id: String, _ name: String, _ json: String, expects: Bool = true) -> Task<Void, Never>? {
            session.receiveTool(id: id, name: name, parameters: Data(json.utf8), expectsResponse: expects, now: f.now) { reply in
                replies.append(reply)
                if id == "failed-send" { throw URLError(.notConnectedToInternet) }
            } complete: {
                completed.append(id)
            }
        }
        await receive("missing", "check_slot", args)?.value
        session.slotTools = CallSlotTools(context: f.context)
        let pending = receive("before", "check_slot", args)
        #expect(receive("before", "check_slot", args) == nil)
        await pending?.value
        await receive("due", "note_item", #"{"group":"plan","title":"作業","due":"2026-12-15"}"#, expects: false)?.value
        let note = #"{"group":"plan","title":"作業","start":"2026-12-12 18:00"}"#
        await receive("note", "note_item", note, expects: false)?.value
        await receive("note", "note_item", note, expects: false)?.value
        await receive("after", "check_slot", args)?.value
        await receive("invalid", "find_slots", "[]")?.value
        await receive("unknown", "other", "{}")?.value
        await receive("failed-send", "find_slots", "{}")?.value
        await receive("failed-send", "find_slots", "{}")?.value
        // 題名だけでは結合しない（F1）。due と start の同名メモは別件のまま残る。
        #expect(session.noted == [
            NotedItem(group: "plan", title: "作業", dueAt: "2026-12-15"),
            NotedItem(group: "plan", title: "作業", startAt: "2026-12-12 18:00"),
        ])
        #expect(completed == ["due", "note", "failed-send"])
        #expect(replies.map(\.isError) == [true, false, false, true, true, false])
        #expect(replies[1].text == "置ける")
        #expect(replies[2].text.contains("集中と重なる"))
    }
}
