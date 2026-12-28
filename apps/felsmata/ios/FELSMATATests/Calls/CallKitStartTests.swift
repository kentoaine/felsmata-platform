import CallKit
import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct CallKitStartTests {
    private enum AudioFailure: Error { case category }

    @Test(arguments: [
        ("morning", "朝の確認"), ("evening", "夜のふり返り"),
        ("checkin", "予定のあとの声かけ"), ("nudge", "取りかかりの確認"), ("intake", "タスク候補の確認"),
        ("manual", "FELSMATA"), ("unknown", "FELSMATA")
    ])
    func incomingCallShowsOnlyItsPurpose(raw: String, name: String) {
        let update = CallKitService.incomingUpdate(for: CallKind(rawValue: raw))
        #expect(update.localizedCallerName == name)
        #expect(update.remoteHandle?.value == name)
        #expect(update.remoteHandle?.type == .generic)
        #expect(!update.hasVideo)
    }

    @Test func missingKindDoesNotSuggestAnEvent() {
        #expect(CallKitService.incomingUpdate(for: nil).localizedCallerName == "FELSMATA")
    }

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

struct IncomingCallPlanTests {
    private let now = Date(timeIntervalSince1970: 0)

    @Test(arguments: [0, 1, 60, 300])
    func ringsForSixtySecondsWithinClockSkewTolerance(secondsAfterDeadline: TimeInterval) {
        let plan = IncomingCallPlan(expiresAt: "1970-01-01T00:00:00Z", isBusy: false,
                                    now: now.addingTimeInterval(secondsAfterDeadline))
        #expect(plan == .ring(seconds: 60))
    }

    @Test func endsBeyondClockSkewTolerance() {
        let plan = IncomingCallPlan(expiresAt: "1970-01-01T00:00:00Z", isBusy: false, now: now.addingTimeInterval(301))
        #expect(plan == .endImmediately)
    }

    @Test func endsWhileAnotherCallIsActiveOrRinging() {
        #expect(IncomingCallPlan(expiresAt: "1970-01-01T00:00:50Z", isBusy: true, now: now) == .endImmediately)
        #expect(IncomingCallPlan(expiresAt: "1969-12-31T23:59:00Z", isBusy: true, now: now) == .endImmediately)
        #expect(IncomingCallPlan(expiresAt: nil, isBusy: true, now: now) == .endImmediately)
    }

    @Test func ringsForTheRemainingTimeIncludingFractionalSeconds() {
        #expect(IncomingCallPlan(expiresAt: "1970-01-01T00:00:12.500Z", isBusy: false, now: now) == .ring(seconds: 12.5))
        #expect(IncomingCallPlan(expiresAt: "1970-01-01T00:00:12Z", isBusy: false, now: now) == .ring(seconds: 12))
    }

    @Test func limitsRingingToOneThroughSixtySeconds() {
        #expect(IncomingCallPlan(expiresAt: "1970-01-01T00:00:00.125Z", isBusy: false, now: now) == .ring(seconds: 1))
        #expect(IncomingCallPlan(expiresAt: "1970-01-01T00:02:00Z", isBusy: false, now: now) == .ring(seconds: 60))
    }

    @Test func ringsForFortySecondsWhenTheDeadlineIsMissingOrUnreadable() {
        #expect(IncomingCallPlan(expiresAt: nil, isBusy: false, now: now) == .ring(seconds: 40))
        #expect(IncomingCallPlan(expiresAt: "invalid", isBusy: false, now: now) == .ring(seconds: 40))
        #expect(IncomingCallPlan(expiresAt: "1970-01-01T00:00:12Z?", isBusy: false, now: now) == .ring(seconds: 40))
    }
}

@MainActor
struct RingTimeoutTests {
    @Test func elapsedAfterRingingUntilDeadline() async {
        let deadline = ContinuousClock.now + .milliseconds(5)
        let elapsed = await CallKitService.deadlineElapsed(until: deadline)
        #expect(elapsed)
        #expect(ContinuousClock.now >= deadline)
    }

    @Test func cancellationDoesNotCountAsElapsed() async {
        let timeout = Task { await CallKitService.deadlineElapsed(until: .now + .seconds(1)) }
        timeout.cancel()
        let elapsed = await timeout.value
        #expect(!elapsed)
    }
}
