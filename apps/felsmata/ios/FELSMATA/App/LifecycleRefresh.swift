import Foundation

@MainActor
final class LifecycleRefresh {
    enum Trigger { case load, activation, dayChanged }

    private var inFlight: Task<Void, Never>?
    private var lastRefresh = Date.distantPast

    func start(_ trigger: Trigger, now: Date = .now, operation: @escaping @MainActor () async -> Void) -> Task<Void, Never>? {
        if let inFlight { return inFlight }
        switch trigger {
        case .dayChanged where Calendar.current.isDate(lastRefresh, inSameDayAs: now): return nil
        case .activation where !AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: now): return nil
        default: break
        }
        lastRefresh = now
        let task = Task {
            await operation()
            inFlight = nil
        }
        inFlight = task
        return task
    }
}
