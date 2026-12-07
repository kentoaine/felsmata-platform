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
}
