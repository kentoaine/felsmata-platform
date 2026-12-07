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

        @discardableResult
        func receive(_ metadata: WatchCaptureMetadata, in library: WatchCaptureLibrary, bytes: [UInt8] = [1, 2]) throws -> Bool {
            let incoming = folder.appending(path: UUID().uuidString + ".m4a")
            try Data(bytes).write(to: incoming)
            return try library.receive(file: incoming, metadata: metadata, receivedAt: metadata.finishedAt.addingTimeInterval(3))
        }

        func recordingFiles() throws -> Set<String> {
            let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
            return Set(names).subtracting(["last-owner"])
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
        let entry = CaptureEntry(id: UUID(), finishedAt: .now, receivedAt: .now, owner: UUID())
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
        #expect(!FileManager.default.fileExists(atPath: library.audioURL(capture.id).path))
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
        #expect(try files.recordingFiles() == ["\(second.id.uuidString).json"])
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

    @Test func emptyResultDeletesAudioImmediatelyAndKeepsMetadataUntilReply() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        try library.finish(capture.id, outcome: .noTasks)
        #expect(try files.recordingFiles() == ["\(capture.id.uuidString).json"])
        try Data([1, 2]).write(to: library.audioURL(capture.id))
        let restored = try files.open()
        #expect(restored.notices.first?.text == CaptureOutcome.noTasks.text)
        #expect(restored.pendingReplies.first?.outcome == .noTasks)
        #expect(restored.notices.first?.canRetry == false)
        #expect(try files.recordingFiles() == ["\(capture.id.uuidString).json"])
        #expect(try restored.begin(capture.id) == nil)
        try restored.didQueueReply(capture.id)
        #expect(try files.recordingFiles().isEmpty)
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
        #expect(try files.recordingFiles().isEmpty)
    }

    @Test func terminalResultsExpireEvenWhileWaitingToReply() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let finishedAt = Date(timeIntervalSince1970: 1_700_000_000)
        let empty = WatchCaptureMetadata(id: UUID(), finishedAt: finishedAt)
        let success = WatchCaptureMetadata(id: UUID(), finishedAt: finishedAt)
        let task = WatchCandidate(id: UUID(), title: "確認", minutes: nil)
        for (capture, outcome) in [(empty, CaptureOutcome.noTasks), (success, .success([task]))] {
            try files.receive(capture, in: library)
            try library.finish(capture.id, outcome: outcome)
        }
        let deadline = finishedAt.addingTimeInterval(3 + WatchCaptureMetadata.retentionInterval)
        let before = try files.open(now: deadline.addingTimeInterval(-1))
        #expect(Set(before.pendingReplies.map(\.id)) == [empty.id, success.id])
        let expired = try files.open(now: deadline)
        #expect(expired.pendingReplies.isEmpty)
        #expect(expired.notices.isEmpty)
        #expect(try files.recordingFiles().isEmpty)
    }

    @Test func failedRecordingSurvivesTemporarySignOutForSameOwnerRetry() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        try library.finish(capture.id, outcome: .apiFailed)
        try library.attach(owner: nil)
        #expect(library.notices.isEmpty)
        #expect(try library.begin(capture.id) == nil)
        #expect(try files.recordingFiles() == ["\(capture.id.uuidString).json", "\(capture.id.uuidString).m4a"])
        #expect(try Data(contentsOf: library.audioURL(capture.id)) == Data([1, 2]))
        try library.attach(owner: files.owner)
        #expect(library.notices.first?.canRetry == true)
        #expect(try library.begin(capture.id)?.attempt == 2)
    }

    @Test func recordingDuringTemporarySignOutUsesLastOwnerAfterRelaunch() throws {
        let files = try Files()
        defer { files.remove() }
        let signedIn = try files.open()
        try signedIn.attach(owner: nil)
        let library = WatchCaptureLibrary(directory: files.directory)
        try library.attach(owner: nil)
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        #expect(try files.receive(capture, in: library))
        #expect(try library.begin(capture.id) == nil)
        try library.finish(capture.id, outcome: .apiFailed)
        #expect(library.pendingReplies.isEmpty)
        let metadata = try Data(contentsOf: files.directory.appending(path: "\(capture.id.uuidString).json"))
        #expect(try JSONDecoder().decode(CaptureEntry.self, from: metadata).owner == files.owner)
        try library.attach(owner: files.owner)
        let reply = try #require(library.pendingReplies.first)
        #expect(reply.owner == files.owner)
        let retry = try #require(try library.begin(capture.id))
        #expect(retry.attempt == reply.attempt + 1)
        try library.finish(capture.id, outcome: .apiFailed)
        try library.attach(owner: UUID())
        #expect(library.notices.isEmpty)
        #expect(library.pendingReplies.isEmpty)
        let otherOwner = try library.begin(capture.id)
        #expect(otherOwner == nil)

        try library.attach(owner: files.owner)
        #expect(library.notices.isEmpty)
        #expect(library.pendingReplies.isEmpty)
        #expect(try files.recordingFiles().isEmpty)
    }

    @Test func interruptedRecordingCanRetryAfterTemporarySignOut() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        try library.attach(owner: nil)
        try library.attach(owner: files.owner)
        #expect(library.pendingReplies.first?.outcome == .apiFailed)
        #expect(library.notices.first?.canRetry == true)
        #expect(try library.begin(capture.id)?.attempt == 2)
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
        #expect(try files.recordingFiles() == ["\(recent.id.uuidString).m4a", "\(recent.id.uuidString).json"])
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
        #expect(try files.recordingFiles() == ["\(second.id.uuidString).m4a", "\(second.id.uuidString).json"])
    }

    @Test func deleteAllIncludesActiveAndUnindexedFiles() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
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

    @Test func differentAccountAfterRelaunchPurgesFilesUsingLastOwnerAlone() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        try Data([3]).write(to: library.audioURL(UUID()))
        let restored = WatchCaptureLibrary(directory: files.directory)
        try restored.attach(owner: UUID())
        #expect(restored.notices.isEmpty)
        #expect(try files.recordingFiles().isEmpty)
    }

    @Test func explicitSignOutPurgesRecordingAndRejectsLateDeliveryAfterRelaunch() throws {
        let files = try Files()
        defer { files.remove() }
        let library = try files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        try library.finish(capture.id, outcome: .apiFailed)
        try library.attach(owner: nil, signingOut: true)
        #expect(library.pendingReplies.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: files.directory.path))
        let relaunched = WatchCaptureLibrary(directory: files.directory)
        let late = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let incoming = files.folder.appending(path: "late.m4a")
        for signedOut in [library, relaunched] {
            try Data([1, 2]).write(to: incoming)
            let kept = try signedOut.receive(file: incoming, metadata: late, receivedAt: .now)
            #expect(!kept)
            #expect(!FileManager.default.fileExists(atPath: incoming.path))
        }
        try relaunched.attach(owner: UUID())
        #expect(relaunched.notices.isEmpty)
        #expect(relaunched.pendingReplies.isEmpty)
        #expect(try relaunched.begin(late.id) == nil)
        #expect(try files.recordingFiles().isEmpty)
    }

    @Test(arguments: [false, true])
    func previousVersionRecordingCannotBeClaimed(hasDifferentOwner: Bool) throws {
        let files = try Files()
        defer { files.remove() }
        try FileManager.default.createDirectory(at: files.directory, withIntermediateDirectories: true)
        let entry = CaptureEntry(id: UUID(), finishedAt: .now, receivedAt: .now, owner: hasDifferentOwner ? UUID() : nil,
                                 attempt: 1, outcome: .apiFailed, needsReply: true)
        try JSONEncoder().encode(entry).write(to: files.directory.appending(path: "\(entry.id.uuidString).json"))
        try Data([1, 2]).write(to: files.directory.appending(path: "\(entry.id.uuidString).m4a"))
        let restored = try files.open()
        #expect(restored.notices.isEmpty)
        #expect(restored.pendingReplies.isEmpty)
        #expect(try restored.begin(entry.id) == nil)
        #expect(try files.recordingFiles().isEmpty)
    }
}
