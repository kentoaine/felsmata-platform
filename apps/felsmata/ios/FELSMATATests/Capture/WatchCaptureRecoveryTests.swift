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
        let capture = try initial.recording()
        try initial.attach(owner: nil)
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

        let capture = try library.recording()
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
        #expect(restored.resumableIDs(speechAuthorized: false).isEmpty)
        #expect(restored.notices.first?.needsReview == true)
        let approved = try #require(restored.review(capture.id))
        #expect(!restored.mayExtract(capture.id))
        #expect(restored.mayExtract(capture.id, approved: approved))
        #expect(!restored.mayExtract(UUID(), approved: approved))
        try restored.saveTranscript(capture.id, transcript: "別のメモ")
        #expect(!restored.mayExtract(capture.id, approved: approved))

        _ = try #require(try restored.begin(capture.id))
        try restored.finish(capture.id, outcome: .noTasks)
        #expect(restored.entry(capture.id)?.savedTranscript == nil)
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(capture.id).path))
    }

    @Test func automaticConsentSurvivesRestartOnlyForThisOwnerAndNewRecordings() throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let directory = folder.appending(path: "recordings")
        let now = Date.now
        let owner = UUID()
        let library = WatchCaptureLibrary(directory: directory)
        try library.attach(owner: owner)
        #expect(!library.automaticExtraction)
        try library.setAutomaticExtraction(true, now: now.addingTimeInterval(-60))
        let old = try library.recording(finishedAt: now.addingTimeInterval(-120))
        let new = try library.recording(finishedAt: now.addingTimeInterval(-30))
        for capture in [old, new] {
            let incoming = folder.appending(path: "memo.m4a")
            try Data([4]).write(to: incoming)
            try library.receive(file: incoming, metadata: capture, receivedAt: now)
            try library.deferProcessing(capture.id, transcript: "下書き")
        }
        let restored = WatchCaptureLibrary(directory: directory)
        try restored.attach(owner: owner)
        #expect(restored.automaticExtraction)
        #expect(restored.resumableIDs(speechAuthorized: true) == [new.id])
        let approval = try #require(restored.review(old.id))
        #expect(!restored.mayExtract(old.id))
        #expect(restored.mayExtract(old.id, approved: approval))
        #expect(!restored.mayExtract(new.id, approved: approval))
        #expect(restored.review(new.id) == nil)
        try restored.setAutomaticExtraction(false)
        #expect(!restored.mayExtract(new.id))
        #expect(restored.review(new.id) != nil)
        try restored.setAutomaticExtraction(true, now: now.addingTimeInterval(10))
        #expect(!restored.mayExtract(new.id))
        try restored.attach(owner: UUID())
        #expect(!restored.automaticExtraction && !restored.mayExtract(old.id, approved: approval))
        #expect(restored.review(old.id) == nil)
    }

    @Test func expiredRecordingsCannotBeSubmittedAfterAPhoneRemainsOpen() throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let library = WatchCaptureLibrary(directory: folder.appending(path: "recordings"))
        try library.attach(owner: UUID())
        let capture = try library.recording()
        let incoming = folder.appending(path: "memo.m4a")
        try Data([1]).write(to: incoming)
        try library.receive(file: incoming, metadata: capture, receivedAt: capture.finishedAt)
        try library.deferProcessing(capture.id, transcript: "見出しを作る")
        let approved = try #require(library.review(capture.id))
        let expired = capture.finishedAt.addingTimeInterval(WatchCaptureMetadata.retentionInterval)
        #expect(!library.mayExtract(capture.id, approved: approved, now: expired))
        try library.removeExpired(now: expired)
        #expect(library.notices.isEmpty && library.entry(capture.id) == nil)
    }

    @Test func reviewMessageDoesNotCarryTheTextOrOverwriteTheResult() throws {
        let start = WatchCaptureStart(generation: UUID(), startedAt: .now)
        let metadata = WatchCaptureMetadata(id: UUID(), start: start, finishedAt: .now)
        var state = WatchCaptureState(metadata: metadata)
        let message = WatchMessage.reviewCapture(metadata.reference)
        #expect(WatchMessage(message.dictionary) == message)
        let unrelated = state.requestReview(WatchCaptureReference(id: UUID(), generation: start.generation))
        let requested = state.requestReview(metadata.reference)
        #expect(!unrelated && requested)
        #expect(state.phase == .checkOnPhone)
        let received = state.receive(.init(capture: metadata.reference, attempt: 2, outcome: .noTasks))
        let late = state.requestReview(metadata.reference)
        #expect(received && !late)
        #expect(state.phase == .result(.noTasks))
    }

    @Test(arguments: [("2026-12-27T14:59:59Z", "2026-12-27"), ("2026-12-27T15:00:00Z", "2026-12-28")])
    func retrySendsOnlyTheTokyoRecordingDay(finished: String, expectedDay: String) async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let directory = folder.appending(path: "recordings")
        let owner = UUID()
        let id = UUID()
        let received = try #require(Timestamp.parse("2026-12-28T14:59:58Z"))
        let library = WatchCaptureLibrary(directory: directory, now: received)
        try library.attach(owner: owner)
        let capture = try library.recording(id: id, finishedAt: try #require(Timestamp.parse(finished)))
        let incoming = folder.appending(path: "incoming.m4a")
        try Data([1]).write(to: incoming)
        try library.receive(file: incoming, metadata: capture, receivedAt: received)
        let first = try #require(try library.begin(id))
        #expect(first.recordedOn == expectedDay)
        try library.deferProcessing(id, transcript: "明日までに資料を送る")

        let restored = WatchCaptureLibrary(directory: directory, now: received.addingTimeInterval(3600))
        try restored.attach(owner: owner)
        let retry = try #require(try restored.begin(id))
        let text = try #require(retry.savedTranscript)
        let url = try #require(URL(string: "https://example.test"))
        let api = APIClient(baseURL: url, accessToken: { "" }) { request in
            let body = try #require(request.httpBody)
            let input = try JSONDecoder().decode([String: String].self, from: body)
            #expect(input == ["captureId": id.uuidString.lowercased(), "transcript": text, "recordedOn": expectedDay])
            let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
            return (Data(#"{"createdTasks":[]}"#.utf8), response)
        }
        _ = try await api.registerCapture(retry.id, transcript: text, recordedOn: retry.recordedOn)
    }

    @Test func speechPermissionFailureResumesAutomaticallyOnceAuthorized() throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let directory = folder.appending(path: "recordings")
        let owner = UUID()
        let library = WatchCaptureLibrary(directory: directory)
        try library.attach(owner: owner)

        let capture = try library.recording()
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
        let start = WatchCaptureStart(generation: UUID(), startedAt: .now)
        let metadata = WatchCaptureMetadata(id: id, start: start, finishedAt: .now)
        let detailed = WatchCaptureReply(capture: metadata.reference, attempt: 1, outcome: .transcriptionFailed,
                                          detail: .speechOnDeviceUnavailable)
        let encoded = try JSONEncoder().encode(detailed)
        let decoded = try JSONDecoder().decode(WatchCaptureReply.self, from: encoded)
        #expect(decoded == detailed)

        var state = WatchCaptureState(metadata: metadata)
        let accepted = state.receive(detailed)
        #expect(accepted)
        #expect(state.displayText == CaptureFailureDetail.speechOnDeviceUnavailable.shortWatchText)

        let legacyJSON = Data("""
        {"id":"\(id.uuidString)","attempt":1,"outcome":{"apiFailed":{}}}
        """.utf8)
        let legacy = try JSONDecoder().decode(WatchCaptureReply.self, from: legacyJSON)
        #expect(legacy.outcome == .apiFailed)
        #expect(legacy.detail == nil)
        #expect(WatchMessage.captureResult(legacy).backgroundNotice == nil)
        var waiting = WatchCaptureState(metadata: metadata)
        let acceptedLegacy = waiting.receive(legacy)
        #expect(!acceptedLegacy)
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
