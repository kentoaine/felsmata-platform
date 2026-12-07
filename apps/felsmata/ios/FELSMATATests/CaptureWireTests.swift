import Foundation
import Testing
@testable import FELSMATA

struct CaptureWireTests {
    private let metadata = WatchCaptureMetadata(id: UUID(), finishedAt: Date(timeIntervalSince1970: 1_800_000_000))
    private let candidate = WatchCandidate(id: UUID(), title: "予定を確認", minutes: nil)

    @Test func recordingMetadataSurvivesPropertyListTransfer() throws {
        let bytes = try PropertyListSerialization.data(fromPropertyList: metadata.dictionary, format: .binary, options: 0)
        let received = try PropertyListSerialization.propertyList(from: bytes, format: nil) as? [String: Any]
        #expect(WatchCaptureMetadata(received) == metadata)
        #expect(WatchCaptureMetadata([WatchMessage.captureKey: true]) == nil)
        var invalid = metadata.dictionary
        invalid["captureID"] = "invalid"
        #expect(WatchCaptureMetadata(invalid) == nil)
        invalid = metadata.dictionary
        invalid["finishedAt"] = Double.nan
        #expect(WatchCaptureMetadata(invalid) == nil)
    }

    @Test func everyResultRoundTripsWithRecordingAndAttempt() {
        let outcomes: [CaptureOutcome] = [.transcriptionFailed, .noTasks, .apiFailed, .registered([candidate])]
        for outcome in outcomes {
            let message = WatchMessage.captureResult(WatchCaptureReply(id: metadata.id, attempt: 2, outcome: outcome))
            #expect(WatchMessage(message.dictionary) == message)
        }
        #expect(WatchMessage([WatchMessage.key: Data("{}".utf8)]) == nil)
    }

    @Test func registrationDistinguishesEmptyFromFailureAndRetainsAudioUntilTasksExist() {
        #expect(CaptureOutcome.registered([]) == .noTasks)
        #expect(CaptureOutcome.registered([candidate]) == .success([candidate]))
        let errors: [CaptureOutcome] = [.transcriptionFailed, .apiFailed]
        #expect(errors.allSatisfy { $0 != .noTasks && $0.isRetryable })
        #expect(CaptureOutcome.noTasks.isRetryable)
        #expect(!CaptureOutcome.success([candidate]).isRetryable)
        #expect(Set((errors + [.noTasks, .success([candidate])]).map(\.logCode)).count == 4)
    }

    @Test func watchWaitsAtMostSixtySecondsFromRecordingEnd() {
        var state = WatchCaptureState(metadata: metadata)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(59.999))
        #expect(state.phase == .extracting)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(60))
        #expect(state.phase == .checkOnPhone)

        let received = state.receive(WatchCaptureReply(id: metadata.id, attempt: 1, outcome: .noTasks))
        #expect(received)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(90))
        #expect(state.phase == .result(.noTasks))
    }

    @Test func aNewerAttemptCanReplaceAFailureOrAnEmptyResultAfterRelaunch() throws {
        var state = WatchCaptureState(metadata: metadata)
        let first = state.receive(WatchCaptureReply(id: metadata.id, attempt: 1, outcome: .apiFailed))
        let retry = state.receive(WatchCaptureReply(id: metadata.id, attempt: 2, outcome: .noTasks))
        #expect(first && retry)
        let restored = try JSONDecoder().decode(WatchCaptureState.self, from: JSONEncoder().encode(state))
        var resumed = restored
        let stale = resumed.receive(WatchCaptureReply(id: metadata.id, attempt: 1, outcome: .transcriptionFailed))
        #expect(!stale)
        let success = WatchCaptureReply(id: metadata.id, attempt: 3, outcome: .success([candidate]))
        let received = resumed.receive(success)
        let duplicate = resumed.receive(success)
        #expect(received && !duplicate)
        resumed.transferFailed(id: metadata.id)
        #expect(resumed.phase == .result(.success([candidate])))
    }

    @Test func oldRecordingCannotCompleteOrFailNewRecording() {
        var state = WatchCaptureState(metadata: metadata)
        let oldID = UUID()
        let old = state.receive(WatchCaptureReply(id: oldID, attempt: 1, outcome: .apiFailed))
        let invalid = state.receive(WatchCaptureReply(id: metadata.id, attempt: 0, outcome: .noTasks))
        #expect(!old && !invalid)
        state.transferFailed(id: oldID)
        #expect(state.phase == .extracting)
        state.transferFailed(id: metadata.id)
        #expect(state.phase == .transferFailed)
        state.checkTimeout(at: metadata.finishedAt.addingTimeInterval(120))
        #expect(state.phase == .transferFailed)
    }
}
