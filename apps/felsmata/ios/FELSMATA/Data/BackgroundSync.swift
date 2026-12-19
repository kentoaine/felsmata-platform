import UIKit

@MainActor
enum BackgroundSync {
    typealias StoreProvider = @MainActor () async -> Store?

    /// 認証の復元や先行する書き込みを待つ時間も含め、OS への完了報告に余裕を残す。
    static func run(now: Date = .now, limit: Duration = .seconds(25),
                    storeWhenReady: @escaping StoreProvider) async -> UIBackgroundFetchResult {
        let deadline = ContinuousClock.now.advanced(by: limit)
        let (results, continuation) = AsyncStream<UIBackgroundFetchResult>.makeStream()
        let timeout = Task {
            do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            continuation.yield(.failed)
        }
        let work = Task {
            guard !Task.isCancelled, let store = await storeWhenReady(), !Task.isCancelled, !store.schedulingStopped else {
                continuation.yield(.noData)
                return
            }
            let sent = await store.scheduleCalls(now: now, background: true)
            continuation.yield(sent ? .newData : .failed)
        }
        defer {
            continuation.finish()
            work.cancel()
            timeout.cancel()
        }
        var iterator = results.makeAsyncIterator()
        return await iterator.next() ?? .failed
    }
}

extension Store {
    func refreshBackgroundSchedule(now: Date) async throws -> Bool {
        if profile == nil {
            let me: MeResponse = try await api.get("/v1/me")
            try Task.checkCancellation()
            guard !schedulingStopped else { return false }
            if profile == nil { profile = me.profile }
        }
        lifeBlocks = try database.lifeBlocks()
        async let calls = writeCallSchedule(now: now)
        lifeRoutine = try database.lifeRoutine()
        readPlanCalendar(now: now)
        let planned = await refreshPlan(now: now, reloadingTasks: true)
        let sent = try await calls
        return sent && planned
    }
}
