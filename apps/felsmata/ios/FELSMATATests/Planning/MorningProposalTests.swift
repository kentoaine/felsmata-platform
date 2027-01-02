import Foundation
import Testing
@testable import FELSMATA

struct MorningProposalTests {
    @Test func readsMillisecondsAndProtectsFixedAndStartedWork() throws {
        let now = try #require(Timestamp.parse("2026-01-01T18:59:00Z"))
        let id = UUID()
        func row(fixed: Bool) -> MorningProposal.Work {
            let start = now.addingTimeInterval(60).timeIntervalSince1970 * 1000
            return .init(id: "slot", taskId: id, actionId: UUID(), start: start, end: start + 900_000, fixed: fixed)
        }
        let work = row(fixed: false)
        #expect(work.minutes == 15)
        #expect(work.movable(at: now))
        #expect(!work.movable(at: work.from))
        #expect(!row(fixed: true).movable(at: now))
        #expect(Timestamp.planDay(now) == "2026-01-01")
        #expect(Timestamp.planDay(work.from) == "2026-01-02")
    }

    @Test func adjustmentAndWithdrawalHaveSeparateWireShapes() throws {
        let v = MorningProposal.Version(proposalId: UUID(), version: 2, inputVersion: String(repeating: "a", count: 64))
        let operation = UUID()
        let request = MorningProposal.Request(operationId: operation, expected: v, day: .init(now: .now, events: []),
                                              change: .init(kind: .shorten, slotId: "slot", minutes: 15))
        let data = try APIClient.encoder.encode(request)
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(Set(body.keys) == ["operationId", "expected", "day", "change"])
        #expect((body["change"] as? [String: Any])?["minutes"] as? Int == 15)
        let withdrawal = MorningProposal.Request(operationId: UUID(), expected: v, date: "2026-01-01")
        let encoded = try APIClient.encoder.encode(withdrawal)
        let fields = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(Set(fields.keys) == ["operationId", "expected", "date"])
    }

    @Test func withdrawingOneActionLeavesAnotherAvailable() {
        let task = UUID(), action = UUID()
        var mute = MorningMute(date: "2026-01-01", actions: [action])
        #expect(mute.contains(task, action))
        #expect(!mute.contains(task, UUID()))
        mute.all = true
        #expect(mute.contains(task, nil))
    }
}
