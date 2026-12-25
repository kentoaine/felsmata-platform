import SwiftUI

struct ForegroundRecovery: ViewModifier {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        let owner = phase == .active ? store.hrvObserverOwner : nil
        return content
            .task(id: owner) {
                guard let owner else { return }
                await store.observeRecovery(for: owner)
            }
            .background {
                if let owner, let row = store.metrics.last, !row.recentHRV.isEmpty {
                    let times = CurrentRecovery.expirations(row, after: store.sources.now())
                    TimelineView(.explicit(times)) { tick in
                        Color.clear.task(id: tick.date) {
                            guard times.contains(tick.date) else { return }
                            await store.applyRecovery(nil, to: owner)
                        }
                    }
                    .id(row.recentHRV.map(\.end))
                }
            }
    }
}

enum CurrentRecovery {
    static func expirations(_ row: DailyMetrics, after now: Date) -> [Date] {
        row.recentHRV.compactMap {
            let boundary = ($0.start ?? $0.end).addingTimeInterval(CapacityReading.tiredSpan)
            return boundary >= now ? boundary.addingTimeInterval(1) : nil
        }.sorted()
    }

    static func updating(_ row: DailyMetrics, samples: [HRVSample], now: Date) -> DailyMetrics? {
        guard row.day == Timestamp.day(now), row.day == Timestamp.planDay(now) else { return nil }
        var selected = [row.day: DailyMetrics(day: row.day, sleepStart: row.sleepStart, sleepEnd: row.sleepEnd)]
        HRVSample.record(samples, in: &selected, now: now)
        let hrv = selected[row.day]
        var result = row
        result.hrv = hrv?.hrv
        result.hrvSource = hrv?.hrvSource ?? "apple"
        result.recentHRV = hrv?.recentHRV ?? []
        result.comparableHRV = hrv?.comparableHRV ?? []
        result.sleepingHRV = hrv?.sleepingHRV
        return result
    }
}

extension Store {
    var hrvObserverOwner: UUID? {
        guard isLoaded, !failed, !schedulingStopped, dayReads == 0, planningReads == 0, activeCall == nil, focus == nil,
              let profile, profile.onboardedAt != nil, profile.metricSources.hrv == "apple",
              database.owner == profile.userId else { return nil }
        return profile.userId
    }

    func observeRecovery(for owner: UUID) async {
        guard owner == hrvObserverOwner else { return }
        do {
            try await HealthReader().observeHRV(from: sources.now()) { samples in
                await applyRecovery(samples, to: owner)
            }
        } catch {
            return
        }
    }

    func applyRecovery(_ samples: [HRVSample]?, to owner: UUID) async {
        let now = sources.now()
        guard !Task.isCancelled, owner == hrvObserverOwner,
              let index = metrics.lastIndex(where: { $0.day == Timestamp.day(now) }),
              metrics[index].day == Timestamp.planDay(now) else { return }
        var row = metrics[index]
        if let samples, let updated = CurrentRecovery.updating(row, samples: samples, now: now) { row = updated }
        let history = metrics.filter { $0.day < row.day }
        let estimates = RecoveryEstimates(row: row, history: history, at: now)
        row.record(estimates.daily)
        if row != metrics[index] {
            metrics[index] = row
            do {
                try database.save([row])
            } catch {
                Self.logger.error("metrics_save_failed")
            }
        }
        await updateCondition(estimates.daily, at: now, displaying: estimates.current)
        guard !Task.isCancelled, owner == hrvObserverOwner, condition == estimates.current else { return }
        if recoverySync.applied != recoveryAdjustment(at: now) {
            await refreshPlan(now: now, recoveryOnly: true)
        }
    }
}
