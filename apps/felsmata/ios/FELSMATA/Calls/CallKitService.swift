import AVFAudio
import CallKit
import Foundation
import LiveKit
import LiveKitWebRTC
import PushKit

enum IncomingCallPlan: Equatable {
    case endImmediately
    case ring(seconds: TimeInterval)

    init(expiresAt: String?, isBusy: Bool, now: Date) {
        guard !isBusy else {
            self = .endImmediately
            return
        }
        let fractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        guard let expiresAt,
              let deadline = expiresAt.wholeMatch(of: fractional)?.output
                ?? expiresAt.wholeMatch(of: Date.ISO8601FormatStyle())?.output else {
            self = .ring(seconds: 40)
            return
        }
        let remaining = deadline.timeIntervalSince(now)
        // APNs は expiration: 0 で遅れて届かないため、期限超過は端末の時計のずれとみなす。
        // 「1 分ほど」のずれの数倍を吸収できる 5 分まで許容し、それを超えたら期限切れにする。
        let clockSkewTolerance: TimeInterval = 5 * 60
        let ringDuration: TimeInterval = 60
        if remaining < -clockSkewTolerance {
            self = .endImmediately
        } else if remaining <= 0 {
            self = .ring(seconds: ringDuration)
        } else {
            self = .ring(seconds: min(ringDuration, max(1, remaining)))
        }
    }
}

@MainActor
final class OutgoingCallStarts {
    enum StartError: Error { case interrupted, timedOut }
    private var pending: [UUID: CheckedContinuation<Void, Error>] = [:]

    func request(_ id: UUID, send: (@escaping @Sendable (Error?) -> Void) -> Void) async throws {
        try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            send { error in
                guard let error else { return }
                Task { @MainActor in self.finish(id, with: .failure(error)) }
            }
        }
    }

    func finish(_ id: UUID, with result: Result<Void, Error>) {
        pending.removeValue(forKey: id)?.resume(with: result)
    }

    func timedOutPerforming(_ action: CXAction) {
        guard let start = action as? CXStartCallAction else { return }
        finish(start.callUUID, with: .failure(StartError.timedOut))
    }

    func interrupt(_ id: UUID) {
        finish(id, with: .failure(StartError.interrupted))
    }

    func providerDidReset() {
        for id in pending.keys { interrupt(id) }
    }
}

/// 発信も着信も CallKit を通す。音声の経路は、CallKit が有効にしてから LiveKit に渡す。
@MainActor
final class CallKitService: NSObject, @preconcurrency CXProviderDelegate, @preconcurrency PKPushRegistryDelegate {
    static let shared = CallKitService()

    var onAnswer: ((UUID, CallInvitation) -> Void)?
    var onEnd: ((UUID) -> Void)?
    var onUnanswered: ((CallKind, CallOutcome.Response) -> Void)?
    var onRingResponse: ((RingResponse) -> Void)?
    var onVoipToken: ((String?) -> Void)?

    private let provider: CXProvider
    private let controller = CXCallController()
    private let outgoingStarts = OutgoingCallStarts()
    private var registry: PKPushRegistry?
    private var reportsInFlight = Set<UUID>()
    private var ringing: [UUID: IncomingCall] = [:]
    private var active = Set<UUID>()
    private var audioActivated = false
    var ownsAudioSession: Bool { !active.isEmpty || audioActivated }

    @MainActor
    private final class IncomingCall {
        let invitation: CallInvitation
        var ringDeadline: ContinuousClock.Instant?

        init(_ invitation: CallInvitation) { self.invitation = invitation }
    }

    override private init() {
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = false
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = false
        provider = CXProvider(configuration: configuration)
        super.init()
        provider.setDelegate(self, queue: nil)
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        try? AudioManager.shared.setEngineAvailability(.none)
    }

    func registerForIncomingCalls() {
        guard registry == nil else { return }
        let registry = PKPushRegistry(queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        self.registry = registry
    }

    func startOutgoing() async throws -> UUID {
        let id = UUID()
        active.insert(id)
        do {
            let action = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: "FELSMATA"))
            try await outgoingStarts.request(id) { completion in
                controller.request(CXTransaction(action: action), completion: completion)
            }
            guard active.contains(id) else { throw OutgoingCallStarts.StartError.interrupted }
        } catch {
            active.remove(id)
            throw error
        }
        return id
    }

    func reportConnected(_ id: UUID) {
        provider.reportOutgoingCall(with: id, connectedAt: .now)
    }

    func end(_ id: UUID?) {
        guard let id, active.remove(id) != nil else { return }
        controller.request(CXTransaction(action: CXEndCallAction(call: id))) { _ in }
    }

    // MARK: - PushKit

    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        onVoipToken?(pushCredentials.token.pushToken)
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        onVoipToken?(nil)
    }

    static func incomingUpdate(for kind: CallKind?, shortCall: ShortCall? = nil) -> CXCallUpdate {
        let defaultName = switch kind {
        case .morning: "朝の確認"
        case .evening: "夜のふり返り"
        case .checkin: "予定のあとの声かけ"
        case .nudge: "取りかかりの確認"
        case .intake: "タスク候補の確認"
        case .manual, nil: "FELSMATA"
        }
        let name = shortCall?.heading ?? defaultName
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: name)
        update.localizedCallerName = name
        update.hasVideo = false
        return update
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                      for type: PKPushType, completion: @escaping () -> Void) {
        Self.reportIncoming(payload.dictionaryPayload) { invitation, update in
            report(invitation, update: update, completion: completion)
        }
    }

    static func reportIncoming(_ payload: [AnyHashable: Any], using report: (CallInvitation, CXCallUpdate) -> Void) {
        let invitation = CallInvitation(payload)
        let kind = payload["shortCallKind"] == nil ? (payload["kind"] as? String).flatMap(CallKind.init(rawValue:)) : nil
        report(invitation, incomingUpdate(for: kind, shortCall: invitation.shortCall))
    }

    private func report(_ invitation: CallInvitation, update: CXCallUpdate, completion: @escaping () -> Void) {
        let incoming = IncomingCall(invitation)
        let callID = invitation.callID ?? UUID()
        let isDuplicate = reportsInFlight.contains(callID) || ringing[callID] != nil || active.contains(callID)
        let id = isDuplicate ? UUID() : callID
        provider.reportNewIncomingCall(with: id, update: update) { [weak self] error in
            Task { @MainActor in
                defer { completion() }
                guard let self else { return }
                self.reportsInFlight.remove(id)
                guard let deadline = incoming.ringDeadline else {
                    if error == nil { self.provider.reportCall(with: id, endedAt: .now, reason: .unanswered) }
                    if !isDuplicate { self.respond(to: incoming, with: .missed) }
                    return
                }
                guard self.ringing[id] === incoming else { return }
                guard error == nil else {
                    self.ringing[id] = nil
                    self.respond(to: incoming, with: .missed)
                    return
                }
                self.startRingTimeout(id, incoming: incoming, until: deadline)
            }
        }
        reportsInFlight.insert(id)
        let plan = IncomingCallPlan(expiresAt: invitation.expiresAt, isBusy: isDuplicate || !active.isEmpty || !ringing.isEmpty, now: .now)
        if case .ring(let seconds) = plan {
            incoming.ringDeadline = .now + .seconds(seconds)
            ringing[id] = incoming
        }
    }

    private func respond(to incoming: IncomingCall, with response: RingResponse.Response) {
        guard let id = incoming.invitation.callID else { return }
        onRingResponse?(RingResponse(callId: id, response: response))
    }

    private func startRingTimeout(_ id: UUID, incoming: IncomingCall, until deadline: ContinuousClock.Instant) {
        Task { [weak self] in
            guard await Self.deadlineElapsed(until: deadline),
                  let self, self.ringing[id] === incoming else { return }
            self.ringing[id] = nil
            self.provider.reportCall(with: id, endedAt: .now, reason: .unanswered)
            self.respond(to: incoming, with: .missed)
            self.onUnanswered?(incoming.invitation.kind, .timedOut)
        }
    }

    static func deadlineElapsed(until deadline: ContinuousClock.Instant) async -> Bool {
        do {
            try await Task.sleep(until: deadline, clock: .continuous)
            return !Task.isCancelled
        } catch {
            return false
        }
    }

    // MARK: - CallKit

    func providerDidReset(_ provider: CXProvider) {
        audioActivated = false
        try? AudioManager.shared.setEngineAvailability(.none)
        outgoingStarts.providerDidReset()
        for id in active {
            onEnd?(id)
        }
        active.removeAll()
        for call in ringing.values { respond(to: call, with: .missed) }
        ringing.removeAll()
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        do {
            try prepareAudio()
            provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: .now)
            action.fulfill()
            outgoingStarts.finish(action.callUUID, with: .success(()))
        } catch {
            action.fail()
            outgoingStarts.finish(action.callUUID, with: .failure(error))
        }
    }

    func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        outgoingStarts.timedOutPerforming(action)
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard let call = ringing.removeValue(forKey: action.callUUID) else { return action.fail() }
        guard (try? prepareAudio()) != nil else {
            respond(to: call, with: .missed)
            return action.fail()
        }
        active.insert(action.callUUID)
        respond(to: call, with: .answered)
        onAnswer?(action.callUUID, call.invitation)
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        outgoingStarts.interrupt(action.callUUID)
        if let call = ringing.removeValue(forKey: action.callUUID) {
            respond(to: call, with: .declined)
            onUnanswered?(call.invitation.kind, .declined)
        }
        if active.remove(action.callUUID) != nil { onEnd?(action.callUUID) }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        audioActivated = true
        LKRTCAudioSession.sharedInstance().audioSessionDidActivate(audioSession)
        try? AudioManager.shared.setEngineAvailability(.default)
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        audioActivated = false
        try? AudioManager.shared.setEngineAvailability(.none)
        LKRTCAudioSession.sharedInstance().audioSessionDidDeactivate(audioSession)
    }

    private func prepareAudio() throws {
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
    }
}
