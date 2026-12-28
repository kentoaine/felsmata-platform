import Foundation
import Testing
@testable import FELSMATA

private let taskID = "00000000-0000-4000-8000-000000000001"
private let first = "00000000-0000-4000-8000-000000000002"
private let second = "00000000-0000-4000-8000-000000000003"

private func plan(decision: String?, capacity: String? = nil) throws -> DayPlanDTO {
    let extra = decision.map { #","decision":"# + $0 } ?? ""
    let summary = capacity.map { #","capacity":"# + $0 } ?? ""
    let json = """
    {"date":"2026-12-11","level":"steady","events":[],"windDownAt":"2026-12-11T14:00:00Z","bedtimeAt":"2026-12-11T15:00:00Z",
     "sleepDebtMinutes":0,"blocks":[{"kind":"focus","start":1797000000000,"end":1797001500000,"taskId":"\(taskID)","stepId":"\(first)","title":"見出し"}],
     "nextAction":{"taskId":"\(taskID)","nodeId":"\(first)","title":"見出し","start":1797000000000}\(extra)\(summary)}
    """
    return try APIClient.decoder.decode(DayPlanDTO.self, from: Data(json.utf8))
}

private func piece(_ action: String, reasons: String = "[]") -> String {
    """
    {"actionId":"\(action)","taskId":"\(taskID)","title":"見出し","start":1797000000000,"end":1797000900000,
     "part":{"index":0,"more":true},"need":2,"reasons":\(reasons),"agreed":false,"starter":false}
    """
}

struct DayDecisionTests {
    @Test func progressCheckStaysOnScreenAndKeepsOnlyTheThreeReplies() throws {
        let decision = try #require(plan(decision: """
        {"progress":[{"taskId":"\(taskID)","actionId":"\(first)","state":"unknown"}],
         "question":{"id":"progress-\(first)-2026-12-11","text":"「見出し」はできた？","topic":"progress","taskId":"\(taskID)",
          "contact":true,"options":[{"id":"done","label":"できた","outcome":"一歩だけ完了"},
          {"id":"not_yet","label":"まだ","outcome":"残りはそのまま"},
          {"id":"breakdown","label":"分け直す","outcome":"分け直す候補にする"}]},
         "breakdownSuggestions":[{"taskId":"\(taskID)","actionId":"\(first)"},{"actionId":"壊れた値"}]}
        """).decision)
        let question = try #require(decision.question)
        #expect(question.topic == .progress)
        #expect(!question.contact)
        #expect(question.options.map(\.label) == ["できた", "まだ", "分け直す"])
        #expect(decision.breakdownSuggestions.map(\.actionId) == [UUID(uuidString: first)])
        #expect(try plan(decision: "{}").decision?.breakdownSuggestions == [])
    }

    @Test func readsStartDaysAndIgnoresNewStatesFromLaterVersions() throws {
        let block = piece(first, reasons: #"[{"kind":"start_today"}]"#)
        let decision = try #require(plan(decision: """
        {"blocks":[\(block)],"startBy":[{"taskId":"\(taskID)","day":"2027-01-09","state":"ahead"},
        {"taskId":"\(second)","day":null,"state":"new"}]}
        """).decision)
        #expect(decision.startBy.map(\.text) == ["1/9 に始める"])
        let firstStep = try #require(decision.blocks.first)
        #expect(HomeCopy.reason(firstStep, dueAt: nil, sleep: .usual, now: .now) == "今日が始める日")
        #expect(try plan(decision: "{}").decision?.startBy.isEmpty == true)
    }

    @Test func optionalSummaryAndMilestonesKeepTheRestOfThePlanReadable() throws {
        let legacy = try plan(decision: "{}")
        #expect(legacy.capacity == nil)
        #expect(legacy.decision?.milestones == [])
        let updated = try plan(decision: """
        {"milestones":[{"goalId":"other"},{"taskId":"\(taskID)","goalId":"\(second)","plannedDay":null,
            "latestDay":"2026-12-12","slackDays":-1}]}
        """, capacity: """
        {"level":"low","basis":["sleep_debt","future","self_tired"],"missing":["new","recovery"],"uncertain":true}
        """)
        #expect(updated.decision?.milestones.count == 1)
        #expect(updated.decision?.milestones.first?.latestDay == "2026-12-12")
        #expect(updated.capacity?.reasons == ["この1週間の睡眠が短め", "「疲れた」と回答"])
        #expect(updated.capacity?.missingInputs == ["回復"])
        let reading = CapacityReading(sleep: .usual, shared: .usual, now: .now, summary: updated.capacity)
        #expect(reading.word == "控えめ（仮）")
        #expect(reading.changes.contains("未確認　回復"))
    }

    @Test(arguments: [("steady", "ふだんどおり"), ("good", "余裕あり"), ("future", "睡眠短め")])
    func usesCurrentLevelsAndFallsBackForUnknownLevels(level: String, word: String) throws {
        let received = try plan(decision: nil, capacity: """
        {"level":"\(level)","basis":["unknown"],"missing":[],"uncertain":false}
        """)
        let reading = CapacityReading(sleep: .short, shared: .short, now: .now, summary: received.capacity)
        #expect(reading.word == word)
        #expect(received.blocks.count == 1)
    }

    @Test func readsThePieceReasonsOutlooksAndQuestion() throws {
        let block = piece(first, reasons: #"[{"kind":"due_soon","dueAt":1797080400000},{"kind":"fits_gap","minutes":20}]"#)
        let decision = try #require(plan(decision: """
        {"blocks":[\(block)],"next":{"kind":"start","block":\(block)},"bands":[{"start":1797000000000,"end":1797003600000,"band":2}],
         "restKnown":false,"outlooks":[{"taskId":"\(taskID)","dueAt":1797080400000,"outlook":"short","remainingMinutes":90,"todayMinutes":50,
         "shortageMinutes":40,"estimated":true,"remedies":["move","ask"]}],"held":[],"conflicts":[],"limitMinutes":187.5,"usedMinutes":25,
         "question":{"id":"q1","text":"毎週ある？","topic":"context","options":[{"id":"a","label":"ある","outcome":"変わる"}]}}
        """).decision)
        guard case .start(let next) = decision.next else { Issue.record("今の一片が読めない"); return }
        #expect(next == decision.blocks.first)
        #expect(next.minutes == 15 && next.part.more && next.need == 2)
        #expect(next.reasons.map(\.kind) == [.dueSoon, .fitsGap])
        #expect(decision.bands.map(\.band) == [2] && !decision.restKnown && decision.limitMinutes == 187)
        #expect(decision.outlooks.first?.shortageMinutes == 40 && decision.outlooks.first?.remedies == [.move, .ask])
        #expect(decision.question?.options.first?.outcome == "変わる")
    }

    @Test func unknownValuesAreSkippedInsteadOfBreakingThePlan() throws {
        let block = piece(second, reasons: #"[{"kind":"new_reason"},{"kind":"must_today"}]"#)
        let decision = try #require(plan(decision: """
        {"blocks":[{"actionId":"broken"},\(block)],"next":{"kind":"someday"},
         "outlooks":[{"taskId":"\(taskID)","dueAt":1,"outlook":"brand_new"},{"taskId":"\(taskID)","dueAt":1,"outlook":"ok","remedies":["fly","ask"]}]}
        """).decision)
        #expect(decision.next == nil)
        #expect(decision.blocks.map(\.actionId.uuidString) == [second])
        #expect(decision.blocks.first?.reasons.map(\.kind) == [.mustToday])
        #expect(decision.outlooks.map(\.remedies) == [[.ask]])
        #expect(decision.question == nil && decision.bands.isEmpty && decision.restKnown)
    }

    @Test(arguments: [("rest", #""until":1797000900000"#), ("wind_down", ""), ("clear", "")])
    func readsTheStatesWithoutABlock(kind: String, extra: String) throws {
        let next = #"{"kind":"\#(kind)"\#(extra.isEmpty ? "" : ",")\#(extra)}"#
        let decision = try #require(plan(decision: "{\"next\":\(next)}").decision)
        switch kind {
        case "rest": #expect(decision.next == .rest(until: Date(timeIntervalSince1970: 1_797_000_900)))
        case "wind_down": #expect(decision.next == .windDown)
        default: #expect(decision.next == .clear)
        }
    }

    @Test func aServerWithoutDecisionGivesTheSameCardFromNextAction() throws {
        let legacy = try plan(decision: nil)
        #expect(legacy.decision == nil)
        let decision = DayDecision(legacy: legacy)
        guard case .start(let next) = decision.next else { Issue.record("次の行動が無い"); return }
        #expect(next.actionId.uuidString == first && next.minutes == 25)
        #expect(decision.bands.isEmpty && decision.outlooks.isEmpty && decision.question == nil)
        var empty = legacy
        empty.nextAction = nil
        empty.blocks = []
        #expect(DayDecision(legacy: empty).next == .clear)
    }

    @Test func nodesReadTheirSizeAndPreparedMaterial() throws {
        let json = """
        {"id":"\(first)","title":"見出し","is_action":true,"position":0,"minutes":15,"minutes_source":"table","demand":{"cognitive":2},
         "preparation":{"summary":"要点","links":["https://example.com/a","http://example.com/b","not a link"]}}
        """
        let node = try APIClient.decoder.decode(TaskNode.self, from: Data(json.utf8))
        #expect(node.minutes == 15)
        #expect(node.preparation?.summary == "要点")
        #expect(node.preparation?.links.map(\.absoluteString) == ["https://example.com/a"])
        let bare = try APIClient.decoder.decode(TaskNode.self, from: Data(#"{"id":"\#(first)","title":"見出し","is_action":true,"position":0,"minutes":null,"preparation":null}"#.utf8))
        #expect(bare.minutes == nil && bare.preparation == nil)
        #expect(!bare.awaitingPreparation)
        var waiting = try APIClient.decoder.decode(TaskNode.self, from: Data(#"""
        {"id":"\#(first)","title":"見出し","is_action":true,"position":0,"prep_requested":true}
        """#.utf8))
        #expect(waiting.awaitingPreparation)
        waiting.preparation = node.preparation
        #expect(!waiting.awaitingPreparation && !waiting.done)
        waiting.preparation = nil
        waiting.doneAt = Date(timeIntervalSince1970: 1_797_000_000)
        #expect(!waiting.awaitingPreparation)
        let task = UUID(), own = UUID(), other = UUID()
        let row = try APIClient.decoder.decode(TaskDTO.self, from: Data(#"""
        {"id":"\#(task)","title":"資料","goal":"","load":"normal","status":"open","source":"manual","created_at":"2026-12-12T00:00:00Z",
         "preparation":{"summary":"全体の要点","links":[]},"fm_task_nodes":[
          {"id":"\#(own)","title":"見出し","is_action":true,"position":0,"splittable":false,"preparation":{"summary":"見出しの案","links":[]}},
          {"id":"\#(other)","title":"本文","is_action":true,"position":1}]}
        """#.utf8))
        let item = TaskMapping.item(row, categories: [], plannedToday: [])
        #expect(item.preparation(for: own)?.summary == "見出しの案" && item.preparation(for: other)?.summary == "全体の要点")
        #expect(item.actions.map(\.splittable) == [false, nil])
    }
}

struct NowCardTests {
    private let now = Date(timeIntervalSince1970: 1_797_000_000)
    private let task = UUID()

    private func piece(_ action: UUID, in minutes: Double, length: Double = 25) -> DayDecision.Piece {
        let start = now.addingTimeInterval(minutes * 60).timeIntervalSince1970 * 1000
        return .init(actionId: action, taskId: task, title: "行動", start: start, end: start + length * 60_000)
    }

    private func tasks(_ actions: [UUID], done: Set<UUID> = []) -> [TaskItem] {
        [TaskItem(id: task, title: "資料", isPlannedToday: true, category: "", statusIsDone: false, tree: TaskTree(actions.enumerated().map {
            TaskNode(id: $1, title: "行動", isAction: true, position: $0, doneAt: done.contains($1) ? now : nil)
        }))]
    }

    private func card(_ decision: DayDecision, _ tasks: [TaskItem], declined: Set<UUID> = [], at time: Date? = nil) -> NowCard {
        NowCard.resolve(decision, tasks: tasks, declined: declined, now: time ?? now)
    }

    @Test func waitingTurnsIntoStartingFiveMinutesBefore() {
        let action = UUID()
        let later = piece(action, in: 30)
        let decision = DayDecision(blocks: [later], next: .wait(later))
        #expect(card(decision, tasks([action])) == .wait(later))
        #expect(card(decision, tasks([action])).changesAt == now.addingTimeInterval(25 * 60))
        #expect(card(decision, tasks([action]), at: now.addingTimeInterval(25 * 60)) == .start(later))
    }

    @Test func declinedOrFinishedActionsAreReplacedByTheNextOne() {
        let actions = [UUID(), UUID(), UUID()]
        let blocks = [piece(actions[0], in: 0), piece(actions[1], in: 4), piece(actions[2], in: 60)]
        let decision = DayDecision(blocks: blocks, next: .start(blocks[0]))
        #expect(card(decision, tasks(actions)) == .start(blocks[0]))
        #expect(card(decision, tasks(actions), declined: [actions[0]]) == .start(blocks[1]))
        #expect(card(decision, tasks(actions, done: [actions[0], actions[1]])) == .wait(blocks[2]))
        #expect(card(decision, tasks(actions), declined: Set(actions)) == .clear(hasOpenTasks: true))
    }

    @Test func restEndsByItselfAndNothingLeftIsStillACard() {
        let action = UUID()
        let block = piece(action, in: 15)
        let decision = DayDecision(blocks: [block], next: .rest(until: now.addingTimeInterval(900)))
        #expect(card(decision, tasks([action])) == .rest(until: now.addingTimeInterval(900)))
        #expect(card(decision, tasks([action]), at: now.addingTimeInterval(901)) == .start(block))
        #expect(card(DayDecision(next: .windDown), []) == .windDown)
        #expect(card(DayDecision(next: .clear), []) == .clear(hasOpenTasks: false))
        #expect(card(DayDecision(), tasks([action], done: [action])) == .clear(hasOpenTasks: false))
    }

    @Test func reasonNamesSleepOnlyWhenSleepWasMeasuredShort() {
        var short = piece(UUID(), in: 0)
        short.reasons = [.init(kind: .shortRest)]
        #expect(HomeCopy.reason(short, dueAt: nil, sleep: .veryShort, now: now).contains("睡眠"))
        for sleep in [RestLevel.usual, .unknown] {
            #expect(!HomeCopy.reason(short, dueAt: nil, sleep: sleep, now: now).contains("睡眠"))
        }
        var two = piece(UUID(), in: 0)
        two.reasons = [.init(kind: .fitsGap, minutes: 20), .init(kind: .mustToday), .init(kind: .starter)]
        #expect(HomeCopy.reason(two, dueAt: nil, sleep: .usual, now: now) == "空き20分に収まる・今日のうちに進めたい分")
        let bare = piece(UUID(), in: 0)
        #expect(HomeCopy.reason(bare, dueAt: now.addingTimeInterval(3600), sleep: .usual, now: now).hasSuffix("が締切"))
        #expect(!HomeCopy.reason(bare, dueAt: nil, sleep: .usual, now: now).isEmpty)
    }

    @Test func shortageIsOneNumber() throws {
        let due = try #require(Timestamp.parse("2026-12-12T17:00:00+09:00"))
        let today = try #require(Timestamp.parse("2026-12-11T10:00:00+09:00"))
        var outlook = DayDecision.Outlook(taskId: task, dueAt: due.timeIntervalSince1970 * 1000, outlook: .short, shortageMinutes: 40)
        #expect(HomeCopy.shortage(outlook, title: "レポート", now: today).detail == "余裕をみると、あと40分必要")
        outlook.shortageMinutes = 90
        outlook.estimated = true
        #expect(HomeCopy.shortage(outlook, title: "レポート", now: today).detail == "余裕をみると、あとおよそ1時間30分必要")
        #expect(HomeCopy.shortage(outlook, title: "レポート", now: today).title.hasPrefix("レポート: "))
        outlook.outlook = .overdue
        #expect(HomeCopy.shortage(outlook, title: "レポート", now: today).detail == "締切を過ぎています")
    }
}
