import Foundation
import Testing
@testable import FELSMATA

struct CaptureWireTests {
    private let metadata = WatchCaptureMetadata(
        id: UUID(), start: WatchCaptureStart(generation: UUID(), startedAt: Date(timeIntervalSince1970: 1_799_999_900)),
        finishedAt: Date(timeIntervalSince1970: 1_800_000_000)
    )
    private let candidate = WatchCandidate(id: UUID(), title: "予定を確認")

    @Test func recordingMetadataSurvivesPropertyListTransfer() throws {
        let bytes = try PropertyListSerialization.data(fromPropertyList: metadata.dictionary, format: .binary, options: 0)
        let received = try PropertyListSerialization.propertyList(from: bytes, format: nil) as? [String: Any]
        #expect(WatchCaptureMetadata(received) == metadata)
        #expect(WatchCaptureMetadata([WatchMessage.captureKey: true]) == nil)
        var invalid = metadata.dictionary
        invalid["captureID"] = "invalid"
        #expect(WatchCaptureMetadata(invalid) == nil)
        invalid = metadata.dictionary
        invalid["finishedAt"] = Date(timeIntervalSince1970: .nan)
        #expect(WatchCaptureMetadata(invalid) == nil)
        for key in ["startedAt", "finishedAt", WatchCaptureContext.generationKey] {
            invalid = metadata.dictionary
            invalid.removeValue(forKey: key)
            #expect(WatchCaptureMetadata(invalid) == nil)
        }
        invalid = metadata.dictionary
        invalid[WatchCaptureContext.generationKey] = "invalid"
        #expect(WatchCaptureMetadata(invalid) == nil)
        for value in [Double.nan, .infinity, metadata.finishedAt.timeIntervalSince1970 + 1] {
            invalid = metadata.dictionary
            invalid["startedAt"] = Date(timeIntervalSince1970: value)
            #expect(WatchCaptureMetadata(invalid) == nil)
        }
    }

    @Test func transferPreservesSubsecondConsentAndReceiptBoundaries() throws {
        let instant = Date(timeIntervalSinceReferenceDate: 820_000_000.0000004)
        let origin = WatchCaptureStart(generation: UUID(), startedAt: instant)
        let original = WatchCaptureMetadata(id: UUID(), start: origin, finishedAt: instant)
        let bytes = try PropertyListSerialization.data(fromPropertyList: original.dictionary, format: .binary, options: 0)
        let received = try PropertyListSerialization.propertyList(from: bytes, format: nil) as? [String: Any]
        let decoded = try #require(WatchCaptureMetadata(received))
        #expect(decoded == original)
        #expect(decoded.canTransfer(at: instant))
        let after = Date(timeIntervalSinceReferenceDate: instant.timeIntervalSinceReferenceDate.nextUp)
        #expect(decoded.start.startedAt < after)
    }

    @Test func accountContextCanClearTheGenerationWithoutSendingAnAccountID() {
        let bound = WatchCaptureContext(generation: metadata.start.generation, speechReady: true)
        #expect(WatchCaptureContext(bound.dictionary) == bound)
        #expect(Set(bound.dictionary.keys) == ["speechReady", "captureGeneration"])
        let signedOut = WatchCaptureContext(generation: nil, speechReady: true)
        #expect(WatchCaptureContext(signedOut.dictionary) == signedOut)
        #expect(WatchCaptureContext(["speechReady": true]).generation == nil)
        #expect(WatchCaptureContext(["captureGeneration": "invalid"]).generation == nil)
    }

    @Test func staleGenerationCannotPublishResultsEvenWithMatchingCaptureIDAndHigherAttempt() {
        var state = WatchCaptureState(metadata: metadata)
        let unrelated = WatchCaptureReference(id: metadata.id, generation: UUID())
        let reviewed = state.requestReview(unrelated)
        let accepted = state.receive(.init(capture: unrelated, attempt: 5, outcome: .success([candidate])))
        #expect(!reviewed && !accepted && state.phase == .extracting)
        let valid = state.receive(.init(capture: metadata.reference, attempt: 1, outcome: .success([candidate])))
        #expect(valid && state.phase == .result(.success([candidate])))
        #expect(state.forStorage.phase == .checkOnPhone)
    }

    @Test func captureSyncAndSelectionKeepTheirReferenceAcrossTheWire() {
        let reference = metadata.reference
        let messages: [WatchMessage] = [
            .captureSync(reference), .sendCapture(reference), .captureReceived(reference),
            .captureUpdated(reference), .reviewCapture(reference),
            .keepCandidates(capture: reference, dropped: [candidate.id]), .selectionAccepted(reference)
        ]
        for message in messages {
            #expect(WatchMessage(message.dictionary) == message)
        }
        let legacy = Data(#"{"keepCandidates":{"kept":[],"dropped":[]}}"#.utf8)
        #expect(WatchMessage([WatchMessage.key: legacy]) == nil)
    }

    @Test func everyResultRoundTripsWithRecordingAndAttempt() {
        let outcomes: [CaptureOutcome] = [.transcriptionFailed, .noTasks, .apiFailed, .registered([candidate])]
        for outcome in outcomes {
            let message = WatchMessage.captureResult(WatchCaptureReply(capture: metadata.reference, attempt: 2, outcome: outcome))
            #expect(WatchMessage(message.dictionary) == message)
        }
        #expect(WatchMessage([WatchMessage.key: Data("{}".utf8)]) == nil)
    }

    @Test func onlyTranscriptionAndAPIFailuresCanRetry() {
        #expect(CaptureOutcome.registered([]) == .noTasks)
        #expect(CaptureOutcome.registered([candidate]) == .success([candidate]))
        let errors: [CaptureOutcome] = [.transcriptionFailed, .apiFailed]
        #expect(errors.allSatisfy { $0 != .noTasks && $0.isRetryable })
        #expect(!CaptureOutcome.noTasks.isRetryable)
        #expect(!CaptureOutcome.success([candidate]).isRetryable)
        #expect(Set((errors + [.noTasks, .success([candidate])]).map(\.logCode)).count == 4)
    }

    @Test func watchWaitsAtMostSixtySecondsFromRecordingEnd() {
        var state = WatchCaptureState(metadata: metadata)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(59.999))
        #expect(state.phase == .extracting)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(60))
        #expect(state.phase == .checkOnPhone)

        let received = state.receive(WatchCaptureReply(capture: metadata.reference, attempt: 1, outcome: .noTasks))
        #expect(received)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(90))
        #expect(state.phase == .result(.noTasks))
    }

    @Test func aNewerAttemptCanReplaceAFailureButEmptyResultIsFinalAfterRelaunch() throws {
        var state = WatchCaptureState(metadata: metadata)
        let first = state.receive(WatchCaptureReply(capture: metadata.reference, attempt: 1, outcome: .apiFailed))
        let retry = state.receive(WatchCaptureReply(capture: metadata.reference, attempt: 2, outcome: .noTasks))
        #expect(first && retry)
        let restored = try JSONDecoder().decode(WatchCaptureState.self, from: JSONEncoder().encode(state))
        var resumed = restored
        let stale = resumed.receive(WatchCaptureReply(capture: metadata.reference, attempt: 1, outcome: .transcriptionFailed))
        #expect(!stale)
        let success = WatchCaptureReply(capture: metadata.reference, attempt: 3, outcome: .success([candidate]))
        let received = resumed.receive(success)
        let duplicate = resumed.receive(success)
        #expect(!received && !duplicate)
        resumed.transferFailed(id: metadata.id)
        #expect(resumed.phase == .result(.noTasks))
    }

    @Test func oldRecordingCannotCompleteOrFailNewRecording() {
        var state = WatchCaptureState(metadata: metadata)
        let oldID = UUID()
        let oldReference = WatchCaptureReference(id: oldID, generation: metadata.start.generation)
        let old = state.receive(WatchCaptureReply(capture: oldReference, attempt: 1, outcome: .apiFailed))
        let invalid = state.receive(WatchCaptureReply(capture: metadata.reference, attempt: 0, outcome: .noTasks))
        #expect(!old && !invalid)
        state.transferFailed(id: oldID)
        #expect(state.phase == .extracting)
        state.transferFailed(id: metadata.id)
        #expect(state.phase == .transferFailed)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(120))
        #expect(state.phase == .transferFailed)
    }
}
