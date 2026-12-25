import Foundation
import Testing
@testable import FELSMATA

struct WatchCaptureAudioTests {
    private func makeAudioDirectory() throws -> WatchCaptureAudio {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return WatchCaptureAudio(directory: directory)
    }

    @Test func startupRemovesOnlyExpiredTemporaryRecordings() throws {
        let audio = try makeAudioDirectory()
        defer { try? FileManager.default.removeItem(at: audio.directory) }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let cutoff = now.addingTimeInterval(-WatchCaptureMetadata.retentionInterval)
        let expired = audio.url(for: UUID())
        let atCutoff = audio.url(for: UUID())
        let recent = audio.url(for: UUID())
        let unrelated = audio.directory.appending(path: "capture-not-a-recording.m4a")
        for (file, offset) in [(expired, -1.0), (atCutoff, 0), (recent, 1), (unrelated, -1)] {
            try Data([1]).write(to: file)
            try FileManager.default.setAttributes([.modificationDate: cutoff.addingTimeInterval(offset)], ofItemAtPath: file.path)
        }

        audio.removeExpired(at: now)
        #expect(!FileManager.default.fileExists(atPath: expired.path))
        #expect(!FileManager.default.fileExists(atPath: atCutoff.path))
        #expect(FileManager.default.fileExists(atPath: recent.path))
        #expect(FileManager.default.fileExists(atPath: unrelated.path))
    }

    @Test func onlyTerminalRepliesRemoveTheMatchingRecording() throws {
        let audio = try makeAudioDirectory()
        defer { try? FileManager.default.removeItem(at: audio.directory) }
        let id = UUID()
        let start = WatchCaptureStart(generation: UUID(), startedAt: .now)
        let metadata = WatchCaptureMetadata(id: id, start: start, finishedAt: .now)
        let url = audio.url(for: id)
        #expect(audio.captureID(for: url) == id)
        let other = audio.url(for: UUID())
        try Data([2]).write(to: other)
        let success = CaptureOutcome.success([WatchCandidate(id: UUID(), title: "確認する")])
        for terminal in [CaptureOutcome.noTasks, success] {
            try Data([1]).write(to: url)
            try audio.enqueue(metadata)
            for failure in [CaptureOutcome.transcriptionFailed, .apiFailed] {
                audio.removeIfTerminal(metadata.reference, outcome: failure)
                #expect(FileManager.default.fileExists(atPath: url.path))
            }
            audio.removeIfTerminal(metadata.reference, outcome: terminal)
            #expect(!FileManager.default.fileExists(atPath: url.path))
            #expect(FileManager.default.fileExists(atPath: other.path))
        }
    }

    @Test func offlineQueueSurvivesRestartWithoutChangingTheRecordingOwnerOrStartTime() throws {
        let audio = try makeAudioDirectory()
        defer { try? FileManager.default.removeItem(at: audio.directory) }
        try audio.prepare()
        let now = Date.now
        let start = WatchCaptureStart(generation: UUID(), startedAt: now.addingTimeInterval(-1200))
        let first = WatchCaptureMetadata(id: UUID(), start: start, finishedAt: now.addingTimeInterval(-600))
        let second = WatchCaptureMetadata(id: UUID(), start: start, finishedAt: now)
        for metadata in [second, first] {
            try Data([1]).write(to: audio.url(for: metadata.id))
            try audio.enqueue(metadata)
        }
        let restored = WatchCaptureAudio(directory: audio.directory)
        let other = WatchCaptureReference(id: first.id, generation: UUID())
        #expect(restored.pending(for: nil).isEmpty)
        #expect(restored.pending(for: other.generation).isEmpty)
        #expect(restored.pending(other) == nil)
        restored.acknowledge(other)
        #expect(restored.pending(for: start.generation) == [first, second])
        restored.acknowledge(first.reference)
        #expect(restored.pending(for: start.generation) == [second])
        #expect(!FileManager.default.fileExists(atPath: audio.url(for: first.id).path))
        let expiry = now.addingTimeInterval(WatchCaptureMetadata.retentionInterval)
        #expect(restored.pending(second.reference, at: expiry.addingTimeInterval(-1)) == second)
        #expect(restored.pending(second.reference, at: expiry) == nil)
        restored.removeExpired(at: expiry)
        #expect(try FileManager.default.contentsOfDirectory(atPath: audio.directory.path).isEmpty)
    }

    @Test func unboundAudioIsNeverAdoptedByTheNextWatchContext() throws {
        let audio = try makeAudioDirectory()
        defer { try? FileManager.default.removeItem(at: audio.directory) }
        let file = audio.url(for: UUID())
        try Data([1]).write(to: file)
        #expect(audio.pending(for: UUID()).isEmpty)
        #expect(FileManager.default.fileExists(atPath: file.path))
    }
}
