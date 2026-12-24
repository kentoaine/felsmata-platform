import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct ActionCheckpointTests {
    private func sample() async throws -> (Store, DayDecision.Piece) {
        let now = SampleScene.usual.now()
        let server = SampleServer(now: now, scene: .usual)
        let store = try #require(SampleData.store(server: server, scene: .usual))
        await store.load()
        let piece = try #require(store.nowCard.piece)
        return (store, piece)
    }

    @Test func endingPartlyKeepsTheActionOpenAndReplansFromTheOriginalSize() async throws {
        let (store, piece) = try await sample()
        let original = try #require(store.task(piece.taskId))
        let start = store.sources.now()
        store.startNow(piece, at: start)
        let paused = start.addingTimeInterval(120)
        store.handleFocus(.pause, at: paused)
        let session = try #require(store.focusTracker.session)
        try await store.finishPartly(session, at: paused, progress: .halfway)
        #expect(store.focusTracker.session == nil)
        #expect(store.task(piece.taskId)?.doneCount == original.doneCount)
        #expect(store.task(piece.taskId)?.pendingAction(piece.actionId)?.progressText == "半分できた")
        #expect(store.nowCard.piece?.actionId == piece.actionId)
        #expect(store.nowCard.piece?.minutes == 13)
        for (progress, minutes) in [(50, 13), (75, 7), (0, 25)] {
            try await store.editTree(.edit(piece.actionId, .init(progressPercent: progress)), in: piece.taskId)
            #expect(store.nowCard.piece?.minutes == minutes)
        }
        #expect(store.task(piece.taskId)?.pendingAction(piece.actionId)?.progressText == nil)
        await #expect(throws: APIClient.Failure.self) {
            try await store.finishPartly(session, at: paused, progress: .started)
        }
    }

    @Test func anOlderServerAndCompletedNodesHaveNoPartialEdit() throws {
        var node = TaskNode(id: UUID(), title: "見出し", isAction: true, position: 0)
        #expect(node.checkpoint == nil)
        let half = TaskTreeEdit.edit(node.id, .init(progressPercent: 50))
        #expect(throws: APIClient.Failure.self) { try half.validate(in: TaskTree([node]), isDone: false) }
        node.progressPercent = 0
        try half.validate(in: TaskTree([node]), isDone: false)
        for patch in [TaskNodePatch(progressPercent: 100), TaskNodePatch(done: true, progressPercent: 25)] {
            #expect(throws: APIClient.Failure.self) {
                try TaskTreeEdit.edit(node.id, patch).validate(in: TaskTree([node]), isDone: false)
            }
        }
        node.doneAt = Date()
        #expect(node.checkpoint == nil)
        #expect(throws: APIClient.Failure.self) { try half.validate(in: TaskTree([node]), isDone: false) }
    }
}
