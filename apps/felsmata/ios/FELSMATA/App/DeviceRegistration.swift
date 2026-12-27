import Foundation
import Observation

extension Data {
    var pushToken: String { map { String(format: "%02x", $0) }.joined() }
}

/// トークンごとに登録と解除を直列化する。利用者やトークンが変わったら、前の応答で状態を更新しない。
@MainActor @Observable
final class DeviceRegistration {
    enum Channel: String { case voip, push }
    private let channel: Channel
    private var path: String { "/v1/devices/\(channel.rawValue)" }
    private(set) var state = PushRegistration.unregistered
    @ObservationIgnored private var token: String?
    @ObservationIgnored private var deviceID: UUID?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var pending: (generation: Int, task: Task<Void, Never>)?

    init(_ channel: Channel) {
        self.channel = channel
    }

    func reset() {
        generation += 1
        state = .unregistered
    }

    func wait() async { await pending?.task.value }

    func update(_ value: String?, store: Store?, environment: PushEnvironment) -> Task<Void, Never>? {
        let previous = token
        token = value
        if previous != value { reset() }
        if value != nil { return register(store: store, environment: environment) }
        guard let previous, let store else { return nil }
        return queue(onFailure: PushRegistration.unregisterFailed) { [path] in
            try await store.api.send("DELETE", path, ["token": previous])
            return .unregistered
        }
    }

    private func voipDeviceID(for store: Store?) -> UUID? {
        guard channel == .voip, let store, store.sharesCallPlan else { return nil }
        return store.callPrompts.deviceId
    }

    func register(store: Store?, environment: PushEnvironment, serverDevice: Bool? = nil) -> Task<Void, Never>? {
        let id = voipDeviceID(for: store)
        if deviceID != id {
            deviceID = id
            reset()
        }
        if let pending, pending.generation == generation { return pending.task }
        guard state.shouldSend(token: token, hasStore: store != nil, serverDevice: serverDevice),
              let token, let store else { return nil }
        return queue(onFailure: PushRegistration.failed) { [generation] in
            guard generation == self.generation else { return .unregistered }
            if self.channel == .voip, store.callPrompts.intensity != nil, store.profile == nil {
                try await store.loadProfileIfNeeded()
            }
            guard generation == self.generation, !store.schedulingStopped else { return .unregistered }
            let id = self.voipDeviceID(for: store)
            self.deviceID = id
            try await store.api.send("PUT", self.path, PushDeviceInput(token: token, environment: environment, deviceId: id))
            return .registered(token: token, at: .now)
        }
    }

    private func queue(onFailure: @escaping (String) -> PushRegistration,
                       _ operation: @escaping @MainActor () async throws -> PushRegistration) -> Task<Void, Never> {
        let previous = pending?.task
        let task = Task { [generation] in
            await previous?.value
            let result: PushRegistration
            do {
                result = try await operation()
            } catch {
                result = onFailure(APIClient.Failure.note(for: error))
            }
            if generation == self.generation { state = result }
            if generation == pending?.generation { pending = nil }
        }
        pending = (generation, task)
        return task
    }
}
