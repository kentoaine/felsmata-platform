import UIKit

@MainActor
enum BackgroundSync {
    typealias StoreProvider = @MainActor () async -> Store?

    /// 認証の復元や先行する書き込みを待つ時間も含め、OS への完了報告に余裕を残す。
    static func run(now: Date = .now, limit: Duration = .seconds(25), suggestion: PlaceSuggestion.Trigger? = nil,
                    resumeRecordings: (@MainActor () async -> Void)? = nil,
                    storeWhenReady: @escaping StoreProvider) async -> UIBackgroundFetchResult {
        await within(limit, fallback: .failed) {
            guard !Task.isCancelled, let store = await storeWhenReady(), !Task.isCancelled, !store.schedulingStopped else {
                return .noData
            }
            let sent = await store.scheduleCalls(now: now, background: true, suggestion: suggestion)
            if !Task.isCancelled, !store.schedulingStopped { await resumeRecordings?() }
            return sent ? .newData : .failed
        }
    }

    static func within<Value: Sendable>(_ limit: Duration, fallback: Value,
                                         operation: @escaping @MainActor () async -> Value) async -> Value {
        let deadline = ContinuousClock.now.advanced(by: limit)
        let (results, continuation) = AsyncStream<Value>.makeStream()
        let timeout = Task {
            do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            continuation.yield(fallback)
        }
        let work = Task {
            guard !Task.isCancelled else { return }
            continuation.yield(await operation())
        }
        defer {
            continuation.finish()
            work.cancel()
            timeout.cancel()
        }
        var iterator = results.makeAsyncIterator()
        return await iterator.next() ?? fallback
    }
}

extension Store {
    func loadProfileIfNeeded() async throws {
        if profile == nil {
            let me: MeResponse = try await api.get("/v1/me")
            try Task.checkCancellation()
            guard !schedulingStopped else { throw CancellationError() }
            if profile == nil { profile = me.profile }
        }
    }

    func refreshBackgroundSchedule(now: Date, suggestion: PlaceSuggestion.Trigger? = nil) async throws -> Bool {
        try await loadProfileIfNeeded()
        // 健康の値は裏で読み直さない。今日すでに判断した睡眠だけを使い、「わからない」で上書きしない。
        if metrics.isEmpty { metrics = try database.metrics() }
        async let prompt: Void = suggestHere(suggestion, now: now)
        lifeBlocks = try database.lifeBlocks()
        async let calls = writeCallSchedule(now: now)
        lifeRoutine = try database.lifeRoutine()
        readPlanCalendar(now: now)
        let planned = await refreshPlan(now: now, reloadingTasks: true)
        if planned, profile?.agentInputSince != nil { await refreshContext() }
        await prompt
        let sent = try await calls
        return sent && planned
    }
}
