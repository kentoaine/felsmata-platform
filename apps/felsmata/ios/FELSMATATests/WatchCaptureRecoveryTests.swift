import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct WatchCaptureRecoveryTests {
    private func makeFolder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    @Test func deferredRecordingSurvivesRelaunchAndResumesWithoutFailing() throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let directory = folder.appending(path: "recordings")
        let owner = UUID()

        let initial = WatchCaptureLibrary(directory: directory)
        try initial.attach(owner: owner)
        try initial.attach(owner: nil)

        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let incoming = folder.appending(path: "incoming.m4a")
        try Data([1, 2, 3]).write(to: incoming)
        #expect(try initial.receive(file: incoming, metadata: capture, receivedAt: .now))
        try initial.deferProcessing(capture.id)

        let relaunched = WatchCaptureLibrary(directory: directory)
        try relaunched.attach(owner: owner)
        #expect(relaunched.pendingReplies.isEmpty)
        #expect(relaunched.resumableIDs(speechAuthorized: false) == [capture.id])
        #expect(relaunched.notices.first?.isDeferred == true)
        #expect(relaunched.notices.first?.text == "あとで続きを処理します")
        #expect(relaunched.notices.first?.canRetry == true)
    }

    @Test func savedTranscriptSurvivesDeferralAndClearsOnTerminalOutcome() throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let directory = folder.appending(path: "recordings")
        let owner = UUID()
        let library = WatchCaptureLibrary(directory: directory)
        try library.attach(owner: owner)

        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let incoming = folder.appending(path: "incoming.m4a")
        try Data([9, 8]).write(to: incoming)
        try library.receive(file: incoming, metadata: capture, receivedAt: .now)
        _ = try #require(try library.begin(capture.id))
        let sample = String(repeating: "仮", count: 8)
        try library.saveTranscript(capture.id, transcript: sample)
        #expect(!FileManager.default.fileExists(atPath: library.audioURL(capture.id).path))
        try library.deferProcessing(capture.id)

        let restored = WatchCaptureLibrary(directory: directory)
        try restored.attach(owner: owner)
        #expect(restored.entry(capture.id)?.savedTranscript == sample)
        #expect(restored.resumableIDs(speechAuthorized: false) == [capture.id])

        _ = try #require(try restored.begin(capture.id))
        try restored.finish(capture.id, outcome: .noTasks)
        #expect(restored.entry(capture.id)?.savedTranscript == nil)
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(capture.id).path))
    }

    @Test func speechPermissionFailureResumesAutomaticallyOnceAuthorized() throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let directory = folder.appending(path: "recordings")
        let owner = UUID()
        let library = WatchCaptureLibrary(directory: directory)
        try library.attach(owner: owner)

        let capture = WatchCaptureMetadata(id: UUID(), finishedAt: .now)
        let incoming = folder.appending(path: "incoming.m4a")
        try Data([4, 5]).write(to: incoming)
        try library.receive(file: incoming, metadata: capture, receivedAt: .now)
        _ = try #require(try library.begin(capture.id))
        try library.finish(capture.id, outcome: .transcriptionFailed, detail: .speechNotDetermined)

        #expect(library.notices.first?.text == "音声認識の許可が必要です")
        #expect(library.notices.first?.detail == .speechNotDetermined)
        #expect(library.resumableIDs(speechAuthorized: false).isEmpty)
        #expect(library.resumableIDs(speechAuthorized: true) == [capture.id])
    }

    @Test func captureReplyDecodesWithAndWithoutFailureDetail() throws {
        let id = UUID()
        let detailed = WatchCaptureReply(id: id, attempt: 1, outcome: .transcriptionFailed, detail: .speechOnDeviceUnavailable)
        let encoded = try JSONEncoder().encode(detailed)
        let decoded = try JSONDecoder().decode(WatchCaptureReply.self, from: encoded)
        #expect(decoded == detailed)

        var state = WatchCaptureState(metadata: WatchCaptureMetadata(id: id, finishedAt: .now))
        let accepted = state.receive(detailed)
        #expect(accepted)
        #expect(state.displayText == CaptureFailureDetail.speechOnDeviceUnavailable.shortWatchText)

        let legacyJSON = Data("""
        {"id":"\(id.uuidString)","attempt":1,"outcome":{"apiFailed":{}}}
        """.utf8)
        let legacy = try JSONDecoder().decode(WatchCaptureReply.self, from: legacyJSON)
        #expect(legacy.outcome == .apiFailed)
        #expect(legacy.detail == nil)
    }

    @Test func chunkingSplitsLongTranscriptOnNaturalBoundariesWithStableUUIDs() {
        let baseID = UUID()
        let text = String(repeating: "レポートを提出する。", count: 25)
        let chunks = CaptureChunking.split(text, baseID: baseID, maxCharacters: 100)
        #expect(chunks.count == 3)
        #expect(chunks.allSatisfy { $0.text.count <= 100 })
        #expect(chunks[0].captureID == baseID)
        #expect(chunks[1].captureID == CaptureChunking.chunkID(base: baseID, index: 1))
        #expect(chunks[2].captureID == CaptureChunking.chunkID(base: baseID, index: 2))
        #expect(Set(chunks.map(\.captureID)).count == 3)
        #expect(chunks.map(\.text).joined() == text)
    }
}
