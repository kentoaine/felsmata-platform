import Foundation

/// 電話に出た・出なかったの記録から、出やすい時間帯と場所を見積もる。記録はこのiPhoneの中にだけある。
struct CallTiming: Equatable {
    struct Stat: Equatable {
        var answered = 0
        var total = 0

        var rate: Double { Double(answered + 1) / Double(total + 2) }
        var isReliablyLow: Bool { total >= 3 && rate < 0.35 }
    }

    private(set) var byHour: [Int: Stat] = [:]
    private(set) var byPlace: [String: Stat] = [:]

    init(outcomes: [CallOutcome] = [], calendar: Calendar = .current) {
        for outcome in outcomes {
            let hour = calendar.component(.hour, from: outcome.at)
            byHour[hour, default: Stat()].total += 1
            if outcome.answered { byHour[hour, default: Stat()].answered += 1 }
            if let place = outcome.place {
                byPlace[place, default: Stat()].total += 1
                if outcome.answered { byPlace[place, default: Stat()].answered += 1 }
            }
        }
    }

    func isLikelyAnswered(at date: Date, calendar: Calendar = .current) -> Bool {
        !(byHour[calendar.component(.hour, from: date)]?.isReliablyLow ?? false)
    }

    func shouldAvoid(place: String?) -> Bool {
        place.flatMap { byPlace[$0] }?.isReliablyLow ?? false
    }

    /// 約 100 m 四方に丸めた場所の名前。
    static func placeKey(latitude: Double, longitude: Double) -> String {
        String(format: "%.3f,%.3f", latitude, longitude)
    }
}

enum CallPlanner {
    static let bufferAfterEvent: TimeInterval = 5 * 60
    static let checkinSpacing: TimeInterval = 90 * 60
    static let maxCheckins = 4

    /// これから 24 時間ぶんの着信の予定。朝と夜の定時、予定が終わった 5 分後の声かけ。
    static func plan(profile: ProfileDTO, events: [BusyInterval], now: Date, timing: CallTiming,
                     currentPlace: String?, calendar: Calendar = .current) -> [PlannedCall] {
        let startOfDay = calendar.startOfDay(for: now)
        let horizon = now.addingTimeInterval(24 * 3600)
        func next(_ minutes: Int?) -> Date? {
            guard let minutes else { return nil }
            let today = startOfDay.addingTimeInterval(TimeInterval(minutes * 60))
            let candidate = today > now ? today : today.addingTimeInterval(24 * 3600)
            return candidate <= horizon ? candidate : nil
        }
        let morning = next(profile.morningCallMinutes)
        let evening = next(profile.eveningCallMinutes)
        var bedtime = startOfDay.addingTimeInterval(TimeInterval(profile.bedtimeMinutes * 60))
        if bedtime <= now { bedtime.addTimeInterval(24 * 3600) }
        let quietUntil = timing.shouldAvoid(place: currentPlace) ? now.addingTimeInterval(2 * 3600) : now

        var checkins: [Date] = []
        for event in events.sorted(by: { $0.end < $1.end }) where event.end.timeIntervalSince(event.start) >= 30 * 60 {
            let at = event.end.addingTimeInterval(bufferAfterEvent)
            let hasRoom = !events.contains { $0.start < at.addingTimeInterval(15 * 60) && $0.end > at }
            let nearFixedCall = [morning, evening].compactMap { $0 }.contains { abs($0.timeIntervalSince(at)) < 45 * 60 }
            let spaced = checkins.last.map { at.timeIntervalSince($0) >= checkinSpacing } ?? true
            guard at > quietUntil, at < bedtime.addingTimeInterval(-3600), at <= horizon,
                  hasRoom, !nearFixedCall, spaced, timing.isLikelyAnswered(at: at, calendar: calendar) else { continue }
            checkins.append(at)
            if checkins.count == maxCheckins { break }
        }

        let planned = [morning.map { PlannedCall(at: $0, kind: .morning) },
                       evening.map { PlannedCall(at: $0, kind: .evening) }].compactMap { $0 }
            + checkins.map { PlannedCall(at: $0, kind: .checkin) }
        return planned.sorted { $0.at < $1.at }
    }
}
