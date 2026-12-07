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

        func open() -> WatchCaptureLibrary {
            let library = WatchCaptureLibrary(directory: folder.appending(path: "recordings"))
            library.owner = owner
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
        let library = files.open()
        let first = WatchCaptureMetadata(id: UUID(), finishedAt: Date(timeIntervalSince1970: 100))
        let second = WatchCaptureMetadata(id: UUID(), finishedAt: first.finishedAt.addingTimeInterval(10))
        for (capture, outcome) in [(first, CaptureOutcome.transcriptionFailed), (second, .apiFailed)] {
            try files.receive(capture, in: library)
            _ = try #require(try library.begin(capture.id))
            try library.finish(capture.id, outcome: outcome)
            try library.didQueueReply(capture.id)
            #expect(try Data(contentsOf: library.audioURL(capture.id)) == Data([1, 2]))
        }

        let restored = files.open()
        #expect(restored.notices.map(\.id) == [second.id, first.id])
        #expect(restored.notices.map(\.text) == [CaptureOutcome.apiFailed.text, CaptureOutcome.transcriptionFailed.text])
        #expect(restored.notices.map(\.canRetry) == [true, true])
        _ = try #require(try restored.begin(first.id))
        #expect(restored.notices.first { $0.id == first.id }?.canRetry == false)
        #expect(restored.notices.first { $0.id == second.id }?.canRetry == true)
    }

    @Test func interruptedRecordingCanResumeAfterRelaunchWithoutReplacingItsAudio() throws {
        let files = try Files()
        defer { files.remove() }
        let library = files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        try files.receive(capture, in: library, bytes: [3, 4])
        let repeated = try library.begin(capture.id)
        #expect(repeated == nil)

        let restored = files.open()
        #expect(restored.notices.first?.canRetry == true)
        _ = try #require(try restored.begin(capture.id))
        #expect(try Data(contentsOf: restored.audioURL(capture.id)) == Data([1, 2]))
    }

    @Test func replySurvivesRelaunchAfterSuccessfulProcessing() throws {
        let files = try Files()
        defer { files.remove() }
        let library = files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        let outcome = CaptureOutcome.registered([WatchCandidate(id: UUID(), title: "資料を読む", minutes: nil)])
        try library.finish(capture.id, outcome: outcome)
        try Data([1, 2]).write(to: library.audioURL(capture.id))

        let restored = files.open()
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(capture.id).path))
        #expect(restored.pendingReplies.count == 1)
        #expect(restored.notices.first?.text == outcome.text)
        #expect(restored.notices.first?.canRetry == false)
        try restored.didQueueReply(capture.id)
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(capture.id).path))
        #expect(files.open().pendingReplies.isEmpty)
        let completed = try restored.begin(capture.id)
        #expect(completed == nil)
    }

    @Test func incompleteReceiptCanAcceptTheFileAgain() throws {
        let files = try Files()
        defer { files.remove() }
        let library = files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let missing = files.folder.appending(path: "missing.m4a")
        #expect(throws: (any Error).self) {
            try library.receive(file: missing, metadata: capture, receivedAt: .now)
        }
        let restored = files.open()
        #expect(restored.notices.isEmpty)
        try files.receive(capture, in: restored)
        #expect(restored.notices.map(\.id) == [capture.id])
        #expect(try Data(contentsOf: restored.audioURL(capture.id)) == Data([1, 2]))
    }

    @Test func noTasksHasItsOwnNoticeAndKeepsAudioForRetry() throws {
        let files = try Files()
        defer { files.remove() }
        let library = files.open()
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        _ = try #require(try library.begin(capture.id))
        try library.finish(capture.id, outcome: .noTasks)
        try library.didQueueReply(capture.id)

        let restored = files.open()
        #expect(restored.notices.first?.text == CaptureOutcome.noTasks.text)
        #expect(restored.notices.first?.canRetry == true)
        #expect(try Data(contentsOf: restored.audioURL(capture.id)) == Data([1, 2]))
        _ = try #require(try restored.begin(capture.id))
    }

    @Test func signedOutRecordingRequiresSignInAndStaysWithItsFirstOwner() throws {
        let files = try Files()
        defer { files.remove() }
        let library = files.open()
        library.owner = nil
        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        try files.receive(capture, in: library)
        let signedOut = try library.begin(capture.id)
        #expect(signedOut == nil)
        try library.finish(capture.id, outcome: .apiFailed)
        let initialAttempt = try #require(library.pendingReplies.first?.attempt)
        try library.didQueueReply(capture.id)

        library.owner = files.owner
        #expect(library.notices.first?.canRetry == true)
        let retry = try #require(try library.begin(capture.id))
        #expect(retry.attempt > initialAttempt)
        try library.finish(capture.id, outcome: .apiFailed)
        library.owner = UUID()
        #expect(library.notices.isEmpty)
        #expect(library.pendingReplies.isEmpty)
        let otherOwner = try library.begin(capture.id)
        #expect(otherOwner == nil)

        library.owner = files.owner
        #expect(library.notices.first?.id == capture.id)
        #expect(library.notices.first?.canRetry == true)
        #expect(library.pendingReplies.map(\.id) == [capture.id])
    }
}
