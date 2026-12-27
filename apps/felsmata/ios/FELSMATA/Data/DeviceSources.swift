import AVFAudio
import Foundation

/// 端末から読むもの。テストとプレビューでは固定の値に差し替える。
struct DeviceSources {
    var healthMetrics: (_ days: Int) async -> [DailyMetrics]
    var events: @MainActor (_ from: Date, _ to: Date) -> [BusyInterval]
    var currentPlace: @MainActor () -> PlaceReading?
    var locationAvailable: @MainActor () -> Bool = { false }
    /// カレンダーを読めないとき、予定の軸は「ゆとりあり」ではなく「未連携」にする。
    var calendarAvailable: () -> Bool = { true }
    var now: () -> Date = { .now }
    var cycleStarts: (_ now: Date) async -> [String] = { _ in [] }
    var sharedInbox: SharedInbox?
    var requestCalendar: () async -> Bool = { false }
    var requestMicrophone: () async -> Bool = { false }

    static let live = DeviceSources(
        healthMetrics: { days in (try? await HealthReader().metrics(days: days)) ?? [] },
        events: { [calendar = CalendarReader()] from, to in
            let reader = PlaceReader.shared
            return calendar.events(from: from, to: to, places: reader.hasPermission ? reader.places : nil)
        },
        currentPlace: { PlaceReader.shared.currentPlace },
        locationAvailable: { PlaceReader.shared.hasPermission },
        calendarAvailable: { CalendarReader.isAuthorized },
        cycleStarts: { now in (try? await CycleReader().cycleStarts(now: now)) ?? [] },
        sharedInbox: .standard,
        requestCalendar: { await CalendarReader().requestAccess() },
        requestMicrophone: { await AVAudioApplication.requestRecordPermission() })
}
