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
        let url = audio.url(for: id)
        #expect(audio.captureID(for: url) == id)
        let other = audio.url(for: UUID())
        try Data([2]).write(to: other)
        let success = CaptureOutcome.success([WatchCandidate(id: UUID(), title: "確認する", minutes: nil)])
        for terminal in [CaptureOutcome.noTasks, success] {
            try Data([1]).write(to: url)
            for failure in [CaptureOutcome.transcriptionFailed, .apiFailed] {
                audio.removeIfTerminal(id, outcome: failure)
                #expect(FileManager.default.fileExists(atPath: url.path))
            }
            audio.removeIfTerminal(id, outcome: terminal)
            #expect(!FileManager.default.fileExists(atPath: url.path))
            #expect(FileManager.default.fileExists(atPath: other.path))
        }
    }
}
