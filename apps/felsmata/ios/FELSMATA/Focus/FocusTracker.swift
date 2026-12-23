import Foundation
import Observation

@MainActor
@Observable
final class FocusTracker {
    enum PlaceAccess { case awaitingProfile, allowed, denied }

    private let api: APIClient
    private let key: String?
    private let defaults: UserDefaults
    private var log: FocusSessionLog
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private var retryDelay: Duration = .seconds(3)
    @ObservationIgnored var placeAccess: @MainActor () -> PlaceAccess = { .denied }
    private(set) var deliveryFailed = false
    private(set) var recordingLost = false

    var session: FocusSessionLog.Session? { log.session }
    var canStart: Bool { log.canStart }

    init(api: APIClient, owner: UUID?, defaults: UserDefaults = .standard) {
        self.api = api
        self.defaults = defaults
        let key = owner.map { "focus.sessions.\($0.uuidString)" }
        self.key = key
        log = key.flatMap { defaults.data(forKey: $0) }
            .flatMap { try? JSONDecoder().decode(FocusSessionLog.self, from: $0) } ?? FocusSessionLog()
    }

    func start(_ target: FocusTarget, titles: FocusSessionLog.Titles? = nil, at now: Date, place: PlaceTag? = nil,
               minutes: Int = FocusSessionLog.focusMinutes, more: Bool = false) {
        let previousID = log.session?.id
        log.start(target, titles: titles, at: now, place: place, minutes: minutes, more: more)
        guard previousID != log.session?.id else { return }
        retryDelay = .seconds(3)
        recordingLost = false
        persist()
        flush()
    }

    @discardableResult
    func apply(_ event: FocusSessionLog.Event, at now: Date, nextPlace: PlaceTag? = nil) -> Bool {
        var updated = log
        updated.apply(event, at: now, nextPlace: nextPlace)
        guard log != updated else { return false }
        log = updated
        persist()
        flush()
        return true
    }

    func confirmCompletion(_ id: UUID) {
        log.confirmCompletion(id: id)
        persist()
    }

    func forgetPlaces() {
        guard log.session?.place != nil || log.pending.contains(where: { $0.place != nil }) else { return }
        log.forgetPlaces()
        persist()
    }

    private func persist() {
        guard let key else { return }
        if log.session == nil && log.pending.isEmpty {
            defaults.removeObject(forKey: key)
        } else if let data = try? JSONEncoder().encode(log) {
            defaults.set(data, forKey: key)
        }
    }

    // 開始は催促の判定にも使う。同じ集中では、開始の応答を待ってから終了を送る。
    @discardableResult
    func flush() -> Task<Void, Never>? {
        if let sending { return sending }
        guard !log.pending.isEmpty else { return nil }
        retry?.cancel()
        retry = nil
        let task = Task { [self] in
            var attempted: Set<String> = []
            while !Task.isCancelled, let entry = log.pending.first(where: { !attempted.contains($0.startedAt) }) {
                if entry.expired(at: .now) {
                    recordingLost = true
                    log.remove(entry)
                } else {
                    do {
                        let access = placeAccess()
                        if entry.place != nil, access == .awaitingProfile {
                            sending = nil
                            return
                        }
                        let body = FocusSessionLog.Upload(entry: entry, sharePlace: access == .allowed)
                        try await api.send("POST", "/v1/focus-sessions", body)
                        log.remove(entry)
                    } catch APIClient.Failure.server(let status, _) where [400, 404, 422].contains(status) {
                        log.remove(entry)
                        recordingLost = true
                    } catch {
                        attempted.insert(entry.startedAt)
                    }
                }
                persist()
            }
            sending = nil
            deliveryFailed = !log.pending.isEmpty
            guard deliveryFailed, !Task.isCancelled else {
                retryDelay = .seconds(3)
                return
            }
            let deadline = ContinuousClock.now + retryDelay
            retryDelay = min(.seconds(120), retryDelay * 2)
            retry = Task { [weak self] in
                do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
                self?.flush()
            }
        }
        sending = task
        return task
    }

    func detach() {
        retry?.cancel()
        sending?.cancel()
    }
}
