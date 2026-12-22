import Foundation
import Testing
@testable import FELSMATA

struct FocusSessionLogTests {
    private let target = FocusTarget(taskID: UUID(), nodeID: UUID())
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private func at(_ seconds: Double) -> Date { start.addingTimeInterval(seconds) }

    private func opened() -> FocusSessionLog {
        var log = FocusSessionLog()
        log.start(target, at: start)
        return log
    }

    private func restored(_ log: FocusSessionLog) throws -> FocusSessionLog {
        try JSONDecoder().decode(FocusSessionLog.self, from: JSONEncoder().encode(log))
    }

    private func body(_ entry: FocusSessionLog.Entry) throws -> [String: Any] {
        let data = try APIClient.encoder.encode(FocusSessionLog.Upload(entry: entry))
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func titlesSurviveRelaunchAndTheNextFocusButStayOutOfRecordings() throws {
        let titles = FocusSessionLog.Titles(task: "資料", action: "見出しを書く")
        var log = FocusSessionLog()
        log.start(target, titles: titles, at: start)
        log = try restored(log)
        #expect(log.session?.titles == titles)
        log.apply(.tick, at: at(1_500))
        log.apply(.takeBreak, at: at(1_510))
        log.apply(.continueFocus, at: at(1_820))
        #expect(log.session?.phase == .working)
        #expect(log.session?.titles == titles)
        for entry in log.pending {
            let json = String(decoding: try APIClient.encoder.encode(FocusSessionLog.Upload(entry: entry)), as: UTF8.self)
            #expect(!json.contains(titles.task) && !json.contains(titles.action))
        }
        let previous = try restored(opened())
        #expect(previous.session?.target == target)
        #expect(previous.session?.titles == nil)
    }

    @Test(arguments: [(10, 10), (50, 50), (90, 90), (180, 180), (200, 180), (0, 1)])
    func lengthFollowsThePlanInTheTimerTheRecordingAndTheNextRound(planned: Int, minutes: Int) throws {
        var log = FocusSessionLog()
        log.start(target, at: start, minutes: planned, more: true)
        log = try restored(log)
        let end = Double(minutes * 60)
        #expect(log.session?.remaining(at: start) == minutes * 60)
        #expect(log.session?.deadline == at(end))
        #expect(log.pending.first?.plannedMinutes == minutes)
        log.apply(.tick, at: at(end))
        #expect(log.session?.phase == .focusEnded && log.session?.needsActionSave == false)
        #expect(log.pending.last?.endReason == .timerDone)
        log.apply(.takeBreak, at: at(end + 1))
        log.apply(.continueFocus, at: at(end + 400))
        #expect(log.session?.minutes == minutes && log.session?.more == true)
    }

    @Test func aLongFocusIsRecordedToItsEndWithinTheLengthTheServerAccepts() throws {
        var log = FocusSessionLog()
        log.start(target, at: start, minutes: 90)
        log.apply(.tick, at: at(3_600))
        #expect(log.session?.phase == .working && log.session?.remaining(at: at(3_600)) == 1_800)
        log.apply(.tick, at: at(5_400))
        #expect(log.pending.map(\.endReason) == [nil, .timerDone])
        for entry in log.pending {
            #expect(try body(entry)["plannedMinutes"] as? Int == 50)
        }
        #expect(log.pending.last?.endedAt.flatMap(Timestamp.parse) == at(5_400))
    }

    @Test func aSessionSavedWithoutALengthKeepsTheDefault() throws {
        let data = try JSONEncoder().encode(opened())
        var saved = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var session = try #require(saved["session"] as? [String: Any])
        session["plannedMinutes"] = nil
        session["more"] = nil
        saved["session"] = session
        let log = try JSONDecoder().decode(FocusSessionLog.self, from: JSONSerialization.data(withJSONObject: saved))
        #expect(log.session?.minutes == 25 && log.session?.deadline == at(1_500))
    }

    @Test(arguments: [FocusSessionLog.Outcome.actionDone, .stopped, .abandoned, .timerDone])
    func openingAndEndingIdentifyTheSameAction(outcome: FocusSessionLog.Outcome) throws {
        var log = opened()
        log.start(target, at: at(1))
        #expect(log.pending.count == 1)
        let opening = try #require(log.pending.first)
        let first = try body(opening)
        #expect(Set(first.keys) == ["taskId", "nodeId", "stepId", "plannedMinutes", "startedAt", "completed"])
        #expect(first["taskId"] as? String == target.taskID.uuidString)
        #expect(first["nodeId"] as? String == target.nodeID.uuidString)
        #expect(first["stepId"] as? String == target.nodeID.uuidString)
        #expect(first["completed"] as? Bool == false)
        #expect(first["plannedMinutes"] as? Int == 25)
        #expect(!opening.expired(at: at(86_400)))
        #expect(opening.expired(at: at(86_401)))
        switch outcome {
        case .timerDone: log.apply(.tick, at: at(1_500))
        case .actionDone: log.apply(.done, at: at(100))
        case .stopped: log.apply(.stop, at: at(100))
        case .abandoned: log.apply(.abandon, at: at(100))
        }
        #expect((log.session?.needsActionSave == true) == (outcome == .actionDone))
        let closing = try #require(log.pending.last)
        let last = try body(closing)
        #expect(Set(last.keys) == Set(first.keys).union(["endedAt", "pausedSeconds", "endReason"]))
        #expect(closing.taskId == opening.taskId && closing.nodeId == opening.nodeId)
        #expect(closing.startedAt == opening.startedAt)
        #expect(last["endReason"] as? String == outcome.rawValue)
        #expect(last["stepId"] as? String == target.nodeID.uuidString)
        #expect(last["completed"] as? Bool == (outcome == .actionDone))
        #expect(last["pausedSeconds"] as? Int == 0)
        #expect(closing.endedAt.flatMap(Timestamp.parse) == at(outcome == .timerDone ? 1_500 : 100))
        log.apply(.stop, at: at(1_501))
        log.apply(.abandon, at: at(1_502))
        #expect(log.pending.count == 2)
        log.remove(opening)
        #expect(log.pending == [closing])
    }

    @Test func zeroOnlyOffersABreakOrAnEnd() throws {
        var log = opened()
        #expect(log.session?.remaining(at: start) == 1_500)
        #expect(log.session?.remaining(at: at(1_499.5)) == 1)
        log.apply(.takeBreak, at: at(1))
        log.apply(.continueFocus, at: at(2))
        #expect(log.session?.phase == .working)
        log.apply(.tick, at: at(1_500))
        log.apply(.tick, at: at(1_501))
        #expect(log.session?.phase == .focusEnded)
        #expect(log.session?.needsActionSave == false)
        #expect(log.pending.map(\.endReason) == [nil, .timerDone])
        #expect(FocusAlarm.reminder(log.session, now: at(1_500)) == nil)
        var stop = log
        stop.apply(.stop, at: at(1_510))
        #expect(stop.session == nil && stop.pending == log.pending)

        let original = try #require(log.session)
        log.apply(.takeBreak, at: at(1_560))
        #expect(log.session?.remaining(at: at(1_560)) == 300)
        let reminder = try #require(FocusAlarm.reminder(log.session, now: at(1_560)))
        #expect(reminder.date == at(1_860) && reminder.title == TaskCopy.breakEnded)
        log.apply(.continueFocus, at: at(1_700))
        log.apply(.done, at: at(1_705))
        #expect(log.session?.phase == .resting)
        #expect(log.pending == stop.pending)
        log = try restored(log)
        log.apply(.tick, at: at(1_900))
        #expect(log.session?.phase == .breakEnded)
        #expect(log.session?.needsActionSave == false)
        var afterBreak = log
        afterBreak.apply(.stop, at: at(1_930))
        #expect(afterBreak.session == nil && afterBreak.pending == stop.pending)

        log.apply(.continueFocus, at: at(1_920))
        let resumed = try #require(log.session)
        #expect(resumed.target == original.target && resumed.id != original.id)
        #expect(resumed.startedAt == at(1_920) && resumed.remaining(at: at(1_920)) == 1_500)
        log.apply(.done, at: at(1_940))
        #expect(log.session?.needsActionSave == true)
        #expect(log.pending.map(\.endReason) == [nil, .timerDone, nil, .actionDone])
        #expect(log.pending[1].endedAt.flatMap(Timestamp.parse) == at(1_500))
        #expect(Timestamp.parse(log.pending[2].startedAt) == at(1_920))
        #expect(log.pending[3].pausedSeconds == 0)
    }

    @Test func pausesAccumulateAndPersistWithoutIncludingRest() throws {
        var log = opened()
        log.apply(.pause, at: at(5))
        log.apply(.pause, at: at(8))
        #expect(log.session?.remaining(at: at(15)) == 1_495)
        #expect(FocusAlarm.reminder(log.session, now: at(15)) == nil)
        log = try restored(log)
        log.apply(.resume, at: at(15.75))
        log.apply(.pause, at: at(20))
        log.apply(.resume, at: at(25.75))
        #expect(log.session?.focusUntil == at(1_516.5))
        #expect(FocusAlarm.reminder(log.session, now: at(26))?.date == at(1_516.5))
        log.apply(.tick, at: at(1_500))
        #expect(log.session?.remaining(at: at(1_500)) == 17)
        log.apply(.tick, at: at(1_517))
        #expect(log.pending.last?.pausedSeconds == 16)
        #expect(log.pending.last?.endReason == .timerDone)
    }

    @Test func explicitCompletionDuringPauseSurvivesRestartAndCannotBeRepeated() throws {
        var log = opened()
        let id = try #require(log.session?.id)
        log.apply(.pause, at: at(10))
        log.apply(.done, at: at(35))
        log = try restored(log)
        log.apply(.done, at: at(40))
        log.apply(.tick, at: at(1_500))
        #expect(log.pending.count == 2)
        #expect(log.pending.last?.pausedSeconds == 25)
        #expect(log.pending.last?.endReason == .actionDone)
        #expect(log.session?.phase == .completed)
        log.confirmCompletion(id: UUID())
        log.start(target, at: at(1_600))
        #expect(log.session?.needsActionSave == true)
        log.confirmCompletion(id: id)
        log.start(target, at: at(1_601))
        #expect(log.session?.phase == .working)
        #expect(log.session?.pausedDuration == 0)
    }

    @Test func foregroundAndRelaunchUseTheDeadlineRatherThanTheWakeTime() throws {
        var log = try restored(opened())
        log.apply(.tick, at: at(1_000))
        #expect(log.session?.remaining(at: at(1_000)) == 500)
        log = try restored(log)
        log.apply(.tick, at: at(18_000))
        #expect(log.session?.phase == .focusEnded)
        #expect(log.session?.needsActionSave == false)
        #expect(log.pending.last?.endedAt.flatMap(Timestamp.parse) == at(1_500))
        log = try restored(log)
        log.apply(.tick, at: at(18_050))
        #expect(log.pending.map(\.endReason) == [nil, .timerDone])
    }

    @Test func fourHoursOfUnfinishedPauseAreAbandonedWithinTheServerLimit() throws {
        var log = opened()
        log.apply(.pause, at: at(10))
        log = try restored(log)
        log.apply(.resume, at: at(15_000))
        #expect(log.session == nil)
        #expect(log.pending.last?.endReason == .abandoned)
        #expect(log.pending.last?.endedAt.flatMap(Timestamp.parse) == at(14_400))
        #expect(log.pending.last?.pausedSeconds == 14_390)
    }

    @Test func lateDoneDoesNotOverwriteTimeoutOrCreateDuplicateEndings() {
        var log = opened()
        log.apply(.done, at: at(1_501))
        #expect(log.session?.needsActionSave == true)
        #expect(log.pending.map(\.endReason) == [nil, .timerDone])
    }

    @Test func immediateRestartUsesANewKeyEvenInTheSameMillisecond() {
        var log = opened()
        log.apply(.stop, at: start)
        log.start(target, at: start)
        #expect(log.pending.count == 3)
        #expect(log.pending.first?.startedAt != log.pending.last?.startedAt)
    }
}
