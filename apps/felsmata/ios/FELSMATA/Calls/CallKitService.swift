import AVFAudio
import CallKit
import Foundation
import LiveKit
import LiveKitWebRTC
import PushKit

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
    static let ringSeconds: TimeInterval = 40

    var onAnswer: ((UUID, CallKind) -> Void)?
    var onEnd: ((UUID) -> Void)?
    var onOutcome: ((CallKind, Bool) -> Void)?
    var onVoipToken: ((String?) -> Void)?

    private let provider: CXProvider
    private let controller = CXCallController()
    private let outgoingStarts = OutgoingCallStarts()
    private var registry: PKPushRegistry?
    private var ringing: [UUID: CallKind] = [:]
    private var active = Set<UUID>()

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
        onVoipToken?(pushCredentials.token.map { String(format: "%02x", $0) }.joined())
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        onVoipToken?(nil)
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                      for type: PKPushType, completion: @escaping () -> Void) {
        let kind = (payload.dictionaryPayload["kind"] as? String).flatMap(CallKind.init(rawValue:)) ?? .checkin
        let id = (payload.dictionaryPayload["callId"] as? String).flatMap(UUID.init(uuidString:)) ?? UUID()
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: "FELSMATA")
        update.localizedCallerName = "FELSMATA"
        update.hasVideo = false
        ringing[id] = kind
        provider.reportNewIncomingCall(with: id, update: update) { [weak self] error in
            Task { @MainActor in
                if error != nil { self?.ringing[id] = nil }
                completion()
            }
        }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.ringSeconds))
            guard let self, let kind = self.ringing.removeValue(forKey: id) else { return }
            self.provider.reportCall(with: id, endedAt: .now, reason: .unanswered)
            self.onOutcome?(kind, false)
        }
    }

    // MARK: - CallKit

    func providerDidReset(_ provider: CXProvider) {
        try? AudioManager.shared.setEngineAvailability(.none)
        outgoingStarts.providerDidReset()
        for id in active {
            onEnd?(id)
        }
        active.removeAll()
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
        guard let kind = ringing.removeValue(forKey: action.callUUID), (try? prepareAudio()) != nil else { return action.fail() }
        active.insert(action.callUUID)
        onOutcome?(kind, true)
        onAnswer?(action.callUUID, kind)
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        outgoingStarts.interrupt(action.callUUID)
        if let kind = ringing.removeValue(forKey: action.callUUID) { onOutcome?(kind, false) }
        if active.remove(action.callUUID) != nil { onEnd?(action.callUUID) }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        LKRTCAudioSession.sharedInstance().audioSessionDidActivate(audioSession)
        try? AudioManager.shared.setEngineAvailability(.default)
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        try? AudioManager.shared.setEngineAvailability(.none)
        LKRTCAudioSession.sharedInstance().audioSessionDidDeactivate(audioSession)
    }

    private func prepareAudio() throws {
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
    }
}
