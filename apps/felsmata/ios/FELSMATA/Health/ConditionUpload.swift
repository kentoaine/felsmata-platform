import Foundation

@MainActor
struct RecoveryEstimates {
    let daily: ConditionEstimate
    let current: ConditionEstimate

    init(row: DailyMetrics, history: [DailyMetrics], at now: Date) {
        daily = ConditionEstimator.estimate(today: row, history: history, sleepNeedMinutes: Store.sleepNeedMinutes)
        current = ConditionEstimator.estimate(today: row, history: history, sleepNeedMinutes: Store.sleepNeedMinutes, now: now)
    }
}

struct RecoverySync {
    struct Adjustment: Equatable {
        let day: String
        let recorded: ConditionInput?
        let omit: Bool
        let ease: Bool
    }

    var uploaded: ConditionUpload?
    var omittedOn: String?
    var applied: Adjustment?
}

extension Store {
    func recoveryAdjustment(at now: Date) -> RecoverySync.Adjustment {
        let day = Timestamp.planDay(now)
        let row = metrics.last { $0.day == day }
        let omit = recoverySync.omittedOn == day || (row != nil && row?.score == nil)
        let uploaded = recoverySync.uploaded
        let recorded = uploaded?.planDay == day && !omit ? uploaded?.input : nil
        let ease: Bool
        if let row, profile?.metricSources.hrv == "apple", day == Timestamp.day(now),
           replies.feeling(at: now) != .good, !row.recentHRV.isEmpty, recorded?.recoveryBand != .low {
            let history = metrics.filter { $0.day < day }
            ease = ConditionEstimator.recoveryAxis(today: row, history: history, now: now).band == .low
        } else {
            ease = false
        }
        return RecoverySync.Adjustment(day: day, recorded: recorded, omit: omit, ease: ease)
    }

    func updateCondition(_ daily: ConditionEstimate, at now: Date, displaying current: ConditionEstimate? = nil) async {
        condition = current ?? daily
        let day = Timestamp.planDay(now)
        guard day == Timestamp.day(now, calendar: Timestamp.planCalendar), day == Timestamp.day(now) else { return }
        recoverySync.omittedOn = day
        if let upload = ConditionUpload.pending(at: now, metricsTimeZone: .current, estimate: daily, lastSent: recoverySync.uploaded) {
            try? await upload.send(using: api) { recoverySync.uploaded = $0 }
        }
        if let input = ConditionInput(daily), recoverySync.uploaded == ConditionUpload(planDay: day, input: input),
           condition == (current ?? daily), !schedulingStopped { recoverySync.omittedOn = nil }
    }
}

struct ConditionUpload: Equatable {
    let planDay: String
    let input: ConditionInput

    static func pending(at now: Date, metricsTimeZone: TimeZone, estimate: ConditionEstimate?,
                        lastSent: Self?) -> Self? {
        guard let input = estimate.flatMap(ConditionInput.init) else { return nil }
        let planDay = Timestamp.planDay(now)
        // 深夜の推定は睡眠がまだ揃わない暦日当日の指標を使う。前日の日中の記録を守り、4時以降に当日分を送る。
        guard planDay == Timestamp.day(now, calendar: Timestamp.planCalendar) else { return nil }
        var metricsCalendar = Timestamp.planCalendar
        metricsCalendar.timeZone = metricsTimeZone
        guard planDay == Timestamp.day(now, calendar: metricsCalendar) else { return nil }

        let upload = Self(planDay: planDay, input: input)
        return upload == lastSent ? nil : upload
    }

    @MainActor
    func send(using api: APIClient, onSuccess: (Self) -> Void) async throws {
        try await api.send("PUT", "/v1/condition/\(planDay)", input)
        onSuccess(self)
    }
}
