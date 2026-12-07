import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct WatchCaptureLibraryTests {
    @MainActor
    private struct Files {
        let folder: URL
        let owner = UUID()

        init() throws {
            folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }

        var directory: URL { folder.appending(path: "recordings") }

        func open(now: Date = .now) throws -> WatchCaptureLibrary {
            let library = WatchCaptureLibrary(directory: directory, now: now)
            try library.attach(owner: owner)
            return library
        }

        func receive(_ metadata: WatchCaptureMetadata, in library: WatchCaptureLibrary, bytes: [UInt8] = [1, 2]) throws {
            let incoming = folder.appending(path: UUID().uuidString + ".m4a")
            try Data(bytes).write(to: incoming)
            try library.receive(file: incoming, metadata: metadata, receivedAt: metadata.finishedAt.addingTimeInterval(3))
        }

        func remove() { try? FileManager.default.removeItem(at: folder) }
    }

    @Test func multipleFailedRecordingsStayAvailableForIndividualRetry() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let first = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let second = WatchCaptureMetadata(id: UUID(), finishedAt: first.finishedAt.addingTimeInterval(10))
        for (capture, outcome) in [(first, CaptureOutcome.transcriptionFailed), (second, .apiFailed)] {
            try files.receive(capture, in: library)
            _ = try #require(try library.begin(capture.id))
            try library.finish(capture.id, outcome: outcome)
            try library.didQueueReply(capture.id)
            #expect(try Data(contentsOf: library.audioURL(capture.id)) == Data([1, 2]))
        }

        let restored = try files.open()
        #expect(restored.notices.map(\.id) == [second.id, first.id])
        #expect(restored.notices.map(\.text) == [CaptureOutcome.apiFailed.text, CaptureOutcome.transcriptionFailed.text])
        #expect(restored.notices.map(\.canRetry) == [true, true])
        _ = try #require(try restored.begin(first.id))
        #expect(restored.notices.first { $0.id == first.id }?.canRetry == false)
        #expect(restored.notices.first { $0.id == second.id }?.canRetry == true)
    }

    @Test func relaunchQueuesFailureForInterruptedAttemptAndWaitsForManualRetry() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        try files.receive(capture, in: library, bytes: [3, 4])
        let repeated = try library.begin(capture.id)
        #expect(repeated == nil)

        let restored = try files.open()
        let reply = try #require(restored.pendingReplies.first)
        #expect(reply.id == capture.id)
        #expect(reply.outcome == .apiFailed)
        #expect(reply.attempt == 1)
        #expect(restored.notices.first?.canRetry == true)
        try restored.didQueueReply(capture.id)
        let reopened = try files.open()
        #expect(reopened.pendingReplies.isEmpty)
        #expect(try reopened.begin(capture.id)?.attempt == 2)
        #expect(try Data(contentsOf: restored.audioURL(capture.id)) == Data([1, 2]))
    }

    @Test func interruptedStateQueuesOneFailureEvenBeforeFirstAttempt() throws {
        let entry = CaptureEntry(id: UUID(), finishedAt: .now, receivedAt: .now)
        let recovered = try #require(entry.recoveringInterruptedAttempt())
        #expect(recovered.attempt == 1)
        #expect(recovered.outcome == .apiFailed)
        #expect(recovered.needsReply)
        #expect(recovered.recoveringInterruptedAttempt() == nil)
    }

    @Test func replySurvivesRelaunchAfterSuccessfulProcessing() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        let outcome = CaptureOutcome.registered([WatchCandidate(id: UUID(), title: "資料を読む", minutes: nil)])
        try library.finish(capture.id, outcome: outcome)
        try Data([1, 2]).write(to: library.audioURL(capture.id))

        let restored = try files.open()
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(capture.id).path))
        #expect(restored.pendingReplies.count == 1)
        #expect(restored.notices.first?.text == outcome.text)
        #expect(restored.notices.first?.canRetry == false)
        try restored.didQueueReply(capture.id)
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(capture.id).path))
        #expect(try files.open().pendingReplies.isEmpty)
        let completed = try restored.begin(capture.id)
        #expect(completed == nil)
    }

    @Test func onlyTheLatestQueuedSuccessKeepsItsNoticeWithoutAudio() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let first = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let second = WatchCaptureMetadata(id: UUID(), finishedAt: first.finishedAt.addingTimeInterval(1))
        for capture in [first, second] {
            try files.receive(capture, in: library)
            try library.finish(capture.id, outcome: .success([WatchCandidate(id: UUID(), title: "確認", minutes: nil)]))
            try library.didQueueReply(capture.id)
        }
        let restored = try files.open()
        #expect(restored.notices.map(\.id) == [second.id])
        #expect(restored.notices.first?.canRetry == false)
        #expect(restored.pendingReplies.isEmpty)
        #expect(try FileManager.default.contentsOfDirectory(atPath: files.directory.path) == ["\(second.id.uuidString).json"])
    }

    @Test func incompleteReceiptCanAcceptTheFileAgain() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let missing = files.folder.appending(path: "missing.m4a")
        #expect(throws: (any Error).self) {
            try library.receive(file: missing, metadata: capture, receivedAt: .now)
        }
        let restored = try files.open()
        #expect(restored.notices.isEmpty)
        try files.receive(capture, in: restored)
        #expect(restored.notices.map(\.id) == [capture.id])
        #expect(try Data(contentsOf: restored.audioURL(capture.id)) == Data([1, 2]))
    }

    @Test func emptyResultSurvivesRelaunchThenDeletesAudioAndMetadataAfterReply() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        try library.finish(capture.id, outcome: .noTasks)
        let restored = try files.open()
        #expect(restored.notices.first?.text == CaptureOutcome.noTasks.text)
        #expect(restored.pendingReplies.first?.outcome == .noTasks)
        #expect(restored.notices.first?.canRetry == false)
        #expect(try Data(contentsOf: restored.audioURL(capture.id)) == Data([1, 2]))
        #expect(try restored.begin(capture.id) == nil)
        try restored.didQueueReply(capture.id)
        #expect(try FileManager.default.contentsOfDirectory(atPath: files.directory.path).isEmpty)
        #expect(try files.open().notices.isEmpty)
    }

    @Test func launchCleansEmptyResultAlreadyReportedByPreviousVersion() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        let entry = CaptureEntry(id: capture.id, finishedAt: capture.finishedAt, receivedAt: .now,
                                 owner: files.owner, attempt: 1, outcome: .noTasks, needsReply: false)
        try JSONEncoder().encode(entry).write(to: files.directory.appending(path: "\(capture.id.uuidString).json"))
        let restored = try files.open()
        #expect(restored.notices.isEmpty)
        #expect(restored.pendingReplies.isEmpty)
        #expect(try FileManager.default.contentsOfDirectory(atPath: files.directory.path).isEmpty)
    }

    @Test func signedOutRecordingRequiresSignInAndIsRemovedWhenOwnerChanges() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        try library.attach(owner: nil)
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        let signedOut = try library.begin(capture.id)
        #expect(signedOut == nil)
        try library.finish(capture.id, outcome: .apiFailed)
        let initialAttempt = try #require(library.pendingReplies.first?.attempt)
        try library.didQueueReply(capture.id)

        try library.attach(owner: files.owner)
        #expect(library.notices.first?.canRetry == true)
        let retry = try #require(try library.begin(capture.id))
        #expect(retry.attempt > initialAttempt)
        try library.finish(capture.id, outcome: .apiFailed)
        try library.attach(owner: UUID())
        #expect(library.notices.isEmpty)
        #expect(library.pendingReplies.isEmpty)
        let otherOwner = try library.begin(capture.id)
        #expect(otherOwner == nil)

        try library.attach(owner: files.owner)
        #expect(library.notices.isEmpty)
        #expect(library.pendingReplies.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: files.directory.path))
    }

    @Test func expiresFailuresAtOneDayFromReceiptOrLegacyFinishDate() throws {
        #expect(WatchCaptureMetadata.retentionInterval == 86_400)
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let now = Date.now
        let cutoff = now.addingTimeInterval(-WatchCaptureMetadata.retentionInterval)
        let expired = WatchCaptureMetadata(id: UUID(), finishedAt: cutoff.addingTimeInterval(-3))
        let recent = WatchCaptureMetadata(id: UUID(), finishedAt: cutoff.addingTimeInterval(-2))
        let legacy = WatchCaptureMetadata(id: UUID(), finishedAt: cutoff)
        for capture in [expired, recent, legacy] {
            try files.receive(capture, in: library)
            try library.finish(capture.id, outcome: .transcriptionFailed)
        }
        let legacyEntry = CaptureEntry(id: legacy.id, finishedAt: legacy.finishedAt, receivedAt: nil,
                                       owner: files.owner, attempt: 1, outcome: .apiFailed)
        let legacyURL = files.directory.appending(path: "\(legacy.id.uuidString).json")
        try JSONEncoder().encode(legacyEntry).write(to: legacyURL)

        let restored = try files.open(now: now)
        #expect(restored.notices.map(\.id) == [recent.id])
        #expect(restored.notices.first?.canRetry == true)
        #expect(restored.pendingReplies.map(\.id) == [recent.id])
        let names = try FileManager.default.contentsOfDirectory(atPath: files.directory.path)
        #expect(Set(names) == ["\(recent.id.uuidString).m4a", "\(recent.id.uuidString).json"])
    }

    @Test func deletionRemovesOnlyTheChosenRecordingAndItsPendingReply() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let first = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let second = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        for capture in [first, second] {
            try files.receive(capture, in: library)
            try library.finish(capture.id, outcome: .apiFailed)
        }
        try library.remove(first.id)

        let restored = try files.open()
        #expect(restored.notices.map(\.id) == [second.id])
        #expect(restored.pendingReplies.map(\.id) == [second.id])
        let names = try FileManager.default.contentsOfDirectory(atPath: files.directory.path)
        #expect(Set(names) == ["\(second.id.uuidString).m4a", "\(second.id.uuidString).json"])
    }

    @Test func deleteAllIncludesActiveUnclaimedAndUnindexedFiles() throws {
        let files = try Files()
        defer { files.remove() }
        let library = WatchCaptureLibrary(directory: files.directory)
        let unclaimed = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(unclaimed, in: library)
        try library.attach(owner: files.owner)
        let active = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(active, in: library)
        _ = try #require(try library.begin(active.id))
        try Data([3]).write(to: files.directory.appending(path: UUID().uuidString + ".m4a"))

        try library.removeAll()
        try library.finish(active.id, outcome: .apiFailed)
        #expect(library.notices.isEmpty)
        #expect(library.pendingReplies.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: files.directory.path))
        #expect(try files.open().notices.isEmpty)
    }

    @Test func differentAccountAfterRelaunchPurgesPreviousRecordings() throws {
        let files = try Files()
        defer { files.remove() }
        let library = WatchCaptureLibrary(directory: files.directory)
        try files.receive(WatchCaptureMetadata(id: UUID(), finishedAt: .now), in: library)
        try library.attach(owner: files.owner)
        #expect(library.notices.count == 1)
        let restored = WatchCaptureLibrary(directory: files.directory)
        try restored.attach(owner: UUID())
        #expect(restored.notices.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: files.directory.path))
    }

    @Test func explicitSignOutAlsoDeletesUnclaimedRecordings() throws {
        let files = try Files()
        defer { files.remove() }
        let library = WatchCaptureLibrary(directory: files.directory)
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        try library.finish(capture.id, outcome: .apiFailed)
        try library.attach(owner: nil, signingOut: true)
        #expect(library.pendingReplies.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: files.directory.path))
    }
}
