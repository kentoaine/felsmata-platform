import Foundation
import Testing
@testable import FELSMATA

extension WatchCaptureLibrary {
    func recording(id: UUID = UUID(), startedAt: Date? = nil, finishedAt: Date = .now) throws -> WatchCaptureMetadata {
        let start = WatchCaptureStart(generation: try #require(captureGeneration), startedAt: startedAt ?? finishedAt)
        return WatchCaptureMetadata(id: id, start: start, finishedAt: finishedAt)
    }
}

@MainActor
struct WatchCaptureBoundaryTests {
    private struct Files {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        var directory: URL { folder.appending(path: "recordings") }
        let owner = UUID()

        func open() throws -> WatchCaptureLibrary {
            let library = WatchCaptureLibrary(directory: directory)
            try library.attach(owner: owner)
            return library
        }

        @discardableResult
        func deliver(_ metadata: WatchCaptureMetadata, to library: WatchCaptureLibrary, now: Date = .now) throws -> Bool {
            let incoming = folder.appending(path: UUID().uuidString + ".m4a")
            try Data([1, 2]).write(to: incoming)
            let wire = try #require(WatchCaptureMetadata(metadata.dictionary))
            return try library.receive(file: incoming, metadata: wire, receivedAt: now)
        }

        func remove() { try? FileManager.default.removeItem(at: folder) }
    }

    @Test(arguments: [false, true])
    func offlineRecordingCannotBeClaimedByNextAccount(explicitSignOut: Bool) throws {
        let files = Files()
        defer { files.remove() }
        let library = try files.open()
        let delayed = try library.recording()
        if explicitSignOut { try library.attach(owner: nil, signingOut: true) }
        let next = UUID()
        try library.attach(owner: next)
        try library.setAutomaticExtraction(true, now: .now.addingTimeInterval(-60))
        let restored = WatchCaptureLibrary(directory: files.directory)
        try restored.attach(owner: next)
        #expect(restored.captureGeneration != delayed.start.generation)
        #expect(restored.sync(delayed.reference) == nil)
        #expect(try !files.deliver(delayed, to: restored))
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(delayed.id).path))
        #expect(try restored.begin(delayed.id) == nil)
        #expect(restored.notices.isEmpty && restored.pendingReplies.isEmpty)
        #expect(restored.resumableIDs(speechAuthorized: true).isEmpty)
        #expect(restored.review(delayed.id) == nil && !restored.mayExtract(delayed.id))
        try restored.attach(owner: files.owner)
        #expect(try !files.deliver(delayed, to: restored))
        let fresh = try restored.recording()
        #expect(try files.deliver(fresh, to: restored))
        #expect(restored.notices.map(\.id) == [fresh.id])
    }

    @Test func optInDuringRecordingDoesNotAuthorizeAnySegmentOfThatRecording() throws {
        let files = Files()
        defer { files.remove() }
        let library = try files.open()
        let start = Date.now.addingTimeInterval(-1800)
        let first = try library.recording(startedAt: start, finishedAt: start.addingTimeInterval(600))
        let second = WatchCaptureMetadata(id: UUID(), start: first.start, finishedAt: start.addingTimeInterval(1200))
        try library.setAutomaticExtraction(true, now: start.addingTimeInterval(300))
        let after = try library.recording(startedAt: start.addingTimeInterval(1300), finishedAt: start.addingTimeInterval(1500))
        for capture in [first, second, after] {
            #expect(try files.deliver(capture, to: library))
            try library.deferProcessing(capture.id, transcript: "仮")
        }
        let restored = try files.open()
        #expect(restored.resumableIDs(speechAuthorized: true) == [after.id])
        #expect(!restored.mayExtract(first.id) && !restored.mayExtract(second.id))
        let one = try #require(restored.review(first.id))
        #expect(restored.mayExtract(first.id, approved: one))
        #expect(!restored.mayExtract(second.id, approved: one))
        #expect(restored.mayExtract(after.id))
        try restored.setAutomaticExtraction(false)
        #expect(!restored.mayExtract(after.id))
        try restored.setAutomaticExtraction(true)
        #expect(!restored.mayExtract(after.id))
    }

    @Test func reconnectingWatchUsesItsOriginalContextAndWaitsForThePhoneReceipt() throws {
        let files = Files()
        defer { files.remove() }
        let phone = try files.open()
        let context = WatchCaptureContext(generation: phone.captureGeneration, speechReady: true)
        let generation = try #require(WatchCaptureContext(context.dictionary).generation)
        let watch = WatchCaptureAudio(directory: files.folder.appending(path: "watch"))
        try watch.prepare()
        let started = WatchCaptureStart(generation: generation, startedAt: .now.addingTimeInterval(-600))
        let memo = WatchCaptureMetadata(id: UUID(), start: started, finishedAt: .now.addingTimeInterval(-1))
        try Data([1, 2]).write(to: watch.url(for: memo.id))
        try watch.enqueue(memo)
        try phone.attach(owner: nil)
        #expect(phone.captureGeneration == nil && phone.sync(memo.reference) == nil)
        let reopened = WatchCaptureAudio(directory: watch.directory)
        let queued = try #require(reopened.pending(for: generation).first)
        let restored = try files.open()
        try restored.setAutomaticExtraction(true, now: started.startedAt.addingTimeInterval(300))
        let request = try #require(WatchMessage(WatchMessage.captureSync(queued.reference).dictionary))
        guard case .captureSync(let reference) = request, case .sendCapture(let authorized) = restored.sync(reference) else {
            Issue.record("本人確認後の録音を送れない")
            return
        }
        let pending = try #require(reopened.pending(authorized))
        let copy = files.folder.appending(path: "transfer.m4a")
        try FileManager.default.copyItem(at: reopened.url(for: pending.id), to: copy)
        let payload = try #require(WatchCaptureMetadata(pending.dictionary))
        #expect(try restored.receive(file: copy, metadata: payload, receivedAt: .now))
        #expect(reopened.pending(authorized) != nil)
        guard case .captureReceived(let confirmed) = restored.sync(reference) else {
            Issue.record("受領を確認できない")
            return
        }
        reopened.acknowledge(confirmed)
        #expect(reopened.pending(for: generation).isEmpty)
        #expect(try Data(contentsOf: restored.audioURL(memo.id)) == Data([1, 2]))
        #expect(try !files.deliver(memo, to: restored))
        try restored.deferProcessing(memo.id, transcript: "仮")
        #expect(restored.resumableIDs(speechAuthorized: true).isEmpty)
        #expect(restored.sync(reference) == .reviewCapture(reference))
        let review = try #require(restored.review(memo.id))
        #expect(!restored.mayExtract(memo.id) && restored.mayExtract(memo.id, approved: review))
    }

    @Test func phoneCanOnlyReleaseOrChangeCandidatesForTheMatchingCaptureAndOwner() throws {
        let files = Files()
        defer { files.remove() }
        let library = try files.open()
        let memo = try library.recording()
        let candidate = WatchCandidate(id: UUID(), title: "仮")
        let other = WatchCaptureReference(id: memo.id, generation: UUID())
        #expect(library.sync(memo.reference) == .sendCapture(memo.reference))
        try files.deliver(memo, to: library)
        #expect(library.sync(memo.reference) == .captureReceived(memo.reference))
        try library.finish(memo.id, outcome: .success([candidate]))
        let result = WatchCaptureReply(capture: memo.reference, attempt: 1, outcome: .success([candidate]))
        let message = try #require(library.sync(memo.reference))
        #expect(message == .captureResult(result))
        #expect(message.backgroundNotice == .captureUpdated(memo.reference))
        #expect(library.sync(other) == nil)
        #expect(library.canDrop([candidate.id], from: memo.reference))
        #expect(!library.canDrop([candidate.id], from: other))
        #expect(!library.canDrop([UUID()], from: memo.reference))
        #expect(!library.canDrop([candidate.id, candidate.id], from: memo.reference))
        try library.attach(owner: nil)
        #expect(library.sync(memo.reference) == nil)
        #expect(library.entry(memo.id) == nil)
        #expect(!library.canDrop([candidate.id], from: memo.reference))
        try library.attach(owner: files.owner)
        #expect(library.sync(memo.reference) == message)
        try library.attach(owner: UUID())
        #expect(library.sync(memo.reference) == nil)
        #expect(!library.canDrop([candidate.id], from: memo.reference))
    }

    @Test func confirmationIsForOneAttemptAndDeletionRejectsAnOfflineReplay() throws {
        let files = Files()
        defer { files.remove() }
        let library = try files.open()
        let memo = try library.recording()
        try files.deliver(memo, to: library)
        try library.deferProcessing(memo.id, transcript: "仮")
        let reviewed = try #require(library.review(memo.id))
        #expect(library.sync(memo.reference) == .reviewCapture(memo.reference))
        _ = try #require(try library.begin(memo.id))
        #expect(library.mayExtract(memo.id, approved: reviewed))
        try library.finish(memo.id, outcome: .apiFailed)
        #expect(!library.mayExtract(memo.id, approved: reviewed))
        let retry = try #require(library.review(memo.id))
        #expect(library.mayExtract(memo.id, approved: retry))
        try library.remove(memo.id)
        let restored = try files.open()
        #expect(try !files.deliver(memo, to: restored))
        #expect(restored.notices.isEmpty && restored.pendingReplies.isEmpty)
        #expect(restored.sync(memo.reference) == .captureReceived(memo.reference))
        #expect(!restored.mayExtract(memo.id, approved: retry))
        #expect(!FileManager.default.fileExists(atPath: restored.audioURL(memo.id).path))
    }

    @Test func previousFormatWithAnOwnerAndSavedTextStillNeedsAProvenStart() throws {
        let files = Files()
        defer { files.remove() }
        let library = try files.open()
        try library.setAutomaticExtraction(true, now: .now.addingTimeInterval(-60))
        let old = CaptureEntry(id: UUID(), finishedAt: .now, receivedAt: .now, owner: files.owner, start: nil,
                               deferred: true, savedTranscript: "仮", needsReply: true)
        let location = files.directory.appending(path: "\(old.id.uuidString).json")
        try JSONEncoder().encode(old).write(to: location)
        let restored = try files.open()
        #expect(restored.notices.isEmpty && restored.pendingReplies.isEmpty)
        #expect(restored.resumableIDs(speechAuthorized: true).isEmpty)
        #expect(restored.review(old.id) == nil && !restored.mayExtract(old.id))
        #expect(restored.entry(old.id) == nil)
        #expect(try restored.begin(old.id) == nil)
        #expect(FileManager.default.fileExists(atPath: location.path))
        try restored.removeExpired(now: old.retainedSince.addingTimeInterval(WatchCaptureMetadata.retentionInterval))
        #expect(!FileManager.default.fileExists(atPath: location.path))
    }

    @Test func transferDeadlineAndPhoneRetentionHaveIndependentClocks() throws {
        let files = Files()
        defer { files.remove() }
        let library = try files.open()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let cutoff = now.addingTimeInterval(-WatchCaptureMetadata.retentionInterval)
        let expired = try library.recording(finishedAt: cutoff)
        let future = try library.recording(finishedAt: now.addingTimeInterval(60))
        #expect(try !files.deliver(expired, to: library, now: now))
        #expect(try !files.deliver(future, to: library, now: now))
        let recent = try library.recording(finishedAt: cutoff.addingTimeInterval(1))
        #expect(try files.deliver(recent, to: library, now: now))
        try library.deferProcessing(recent.id, transcript: "仮")
        let deadline = now.addingTimeInterval(WatchCaptureMetadata.retentionInterval)
        let before = WatchCaptureLibrary(directory: files.directory, now: deadline.addingTimeInterval(-1))
        try before.attach(owner: files.owner)
        let approval = try #require(before.review(recent.id))
        #expect(before.mayExtract(recent.id, approved: approval))
        #expect(!before.mayExtract(recent.id, approved: approval, now: deadline))
        let after = WatchCaptureLibrary(directory: files.directory, now: deadline)
        try after.attach(owner: files.owner)
        #expect(after.notices.isEmpty && after.review(recent.id) == nil)
        #expect(try after.begin(recent.id) == nil)
    }

    @Test(arguments: [false, true])
    func withdrawalOrAccountChangeStopsTheNextChunk(switchAccount: Bool) async throws {
        let files = Files()
        defer { files.remove() }
        let library = try files.open()
        try library.setAutomaticExtraction(true, now: .now.addingTimeInterval(-60))
        let memo = try library.recording()
        try files.deliver(memo, to: library)
        let text = String(repeating: "仮", count: CaptureChunking.maxCharacters + 1)
        try library.deferProcessing(memo.id, transcript: text)
        let entry = try #require(try library.begin(memo.id))
        var sent = 0
        let result = await WatchCaptureProcessor.processDetailed(
            id: entry.id, savedTranscript: entry.savedTranscript,
            mayRegister: { library.mayExtract(entry.id) },
            transcribe: { .failed(.empty) },
            registerChunk: { _, _ in
                sent += 1
                if switchAccount {
                    try library.attach(owner: UUID())
                } else {
                    try library.setAutomaticExtraction(false)
                }
                return []
            }
        )
        #expect(sent == 1 && result.deferred)
        #expect(!library.mayExtract(entry.id))
        if switchAccount {
            #expect(library.notices.isEmpty && library.pendingReplies.isEmpty)
        }
    }
}
