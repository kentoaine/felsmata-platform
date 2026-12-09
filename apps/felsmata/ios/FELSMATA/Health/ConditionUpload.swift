import Foundation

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
