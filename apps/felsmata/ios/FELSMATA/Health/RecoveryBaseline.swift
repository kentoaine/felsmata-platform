struct RecoveryBaseline {
    let hrv: [Double]
    let restingHeartRate: [Double]

    init(history: [DailyMetrics]) {
        let past = history.suffix(ConditionEstimator.baselineDays)
        hrv = past.compactMap(\.hrv)
        restingHeartRate = past.compactMap(\.restingHeartRate)
    }

    func emptyMessage(for today: DailyMetrics?) -> String? {
        guard today?.recoveryScore == nil else { return nil }

        let comparableDays: Int
        switch (today?.hrv, today?.restingHeartRate) {
        case (.some, nil): comparableDays = hrv.count
        case (nil, .some): comparableDays = restingHeartRate.count
        default: comparableDays = max(hrv.count, restingHeartRate.count)
        }
        let remaining = ConditionEstimator.minimumBaseline - comparableDays
        return remaining > 0 ? "データがたまるまであと\(remaining)日" : "今日の記録を待っています"
    }
}
