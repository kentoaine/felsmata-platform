import CallKit
import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct CallKitStartTests {
    private enum AudioFailure: Error { case category }

    @Test func acceptedTransactionStillPropagatesProviderFailure() async {
        let starts = OutgoingCallStarts()
        let id = UUID()
        await #expect(throws: AudioFailure.category) {
            try await starts.request(id) { accepted in
                accepted(nil)
                starts.finish(id, with: .failure(AudioFailure.category))
                starts.finish(id, with: .success(()))
            }
        }
    }

    @Test func transactionRejectionKeepsCallKitErrorWithoutProviderCallback() async {
        let starts = OutgoingCallStarts()
        let error = NSError(domain: CXErrorDomainRequestTransaction, code: 2)
        await #expect(throws: error) {
            try await starts.request(UUID()) { completion in completion(error) }
        }
    }

    @Test func completedStartResumesOnlyTheMatchingCall() async throws {
        let starts = OutgoingCallStarts()
        let id = UUID()
        try await starts.request(id) { accepted in
            starts.finish(UUID(), with: .failure(AudioFailure.category))
            starts.finish(id, with: .success(()))
            accepted(nil)
        }
    }

    @Test func timedOutStartActionReachesAcceptedCaller() async {
        let failure = await failureAfterAcceptance { starts, id in
            let action = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: "FELSMATA"))
            starts.timedOutPerforming(action)
        }
        #expect(failure?.diagnosticCode == "callkit_timeout")
        #expect(failure?.userMessage == nil)
    }

    @Test func endCallInterruptsAcceptedCaller() async {
        let failure = await failureAfterAcceptance { starts, id in starts.interrupt(id) }
        #expect(failure?.diagnosticCode == "callkit_interrupted")
        #expect(failure?.userMessage == nil)
    }

    @Test func providerResetInterruptsAcceptedCaller() async {
        let failure = await failureAfterAcceptance { starts, _ in starts.providerDidReset() }
        #expect(failure?.diagnosticCode == "callkit_interrupted")
        #expect(failure?.userMessage == nil)
    }

    private func failureAfterAcceptance(_ notify: (OutgoingCallStarts, UUID) -> Void) async -> CallFailure? {
        let starts = OutgoingCallStarts()
        let id = UUID()
        do {
            try await starts.request(id) { accepted in
                accepted(nil)
                notify(starts, id)
                starts.finish(id, with: .success(()))
            }
            return nil
        } catch {
            return CallFailure.classify(error, at: .callKit)
        }
    }
}
