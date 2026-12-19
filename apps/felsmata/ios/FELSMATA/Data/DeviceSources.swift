import Foundation

/// 端末から読むもの。テストとプレビューでは固定の値に差し替える。
struct DeviceSources {
    var healthMetrics: (_ days: Int) async -> [DailyMetrics]
    var events: (_ from: Date, _ to: Date) -> [BusyInterval]
    var currentPlace: @MainActor () -> PlaceReading?
    /// カレンダーを読めないとき、予定の軸は「ゆとりあり」ではなく「未連携」にする。
    var calendarAvailable: () -> Bool = { true }
    var cycleStarts: (_ now: Date) async -> [String] = { _ in [] }

    static let live = DeviceSources(
        healthMetrics: { days in (try? await HealthReader().metrics(days: days)) ?? [] },
        events: CalendarReader().events,
        currentPlace: { PlaceReader.shared.currentPlace },
        calendarAvailable: { CalendarReader.isAuthorized },
        cycleStarts: { now in (try? await CycleReader().cycleStarts(now: now)) ?? [] })
}
