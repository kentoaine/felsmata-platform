import Foundation

struct CallTiming {
    enum Feature: String, CaseIterable {
        case base = "基本", morning = "朝", beforeNoon = "昼前", afternoon = "午後", evening = "夕方", night = "夜"
        case home = "自宅", work = "学校・職場", away = "出先", unknown = "不明", event = "予定の後", recent = "断った後"

        static func band(_ hour: Int) -> Self {
            switch hour {
            case 6..<9: .morning
            case 9..<12: .beforeNoon
            case 12..<17: .afternoon
            case 17..<20: .evening
            default: .night
            }
        }

        static func place(_ label: PlaceLabel?) -> Self {
            switch label {
            case .home: .home
            case .work: .work
            case .away: .away
            case nil: .unknown
            }
        }

        var prior: Double { self == .base ? 0.6 : (self == .recent ? -0.8 : 0) }
        var rate: Double {
            switch self {
            case .base, .unknown: 0.08
            case .event: 0.12
            case .recent: 0.20
            case .home, .work, .away: 0.65
            default: 0.70
            }
        }
    }

    private struct Sample {
        var at: Date
        var place: PlaceLabel?
        var event: Bool
        var accepted: Bool
        var strength: Double
        var declined = false
        var notification = false
    }

    static let threshold = 0.58
    private(set) var counts: [Feature: Int] = [:]
    private(set) var replies: [EventEnd.Reply: Int] = [:]
    private(set) var responses: [CallOutcome.Response: Int] = [:]
    private(set) var notifiedEnds = Set<Int>()
    private(set) var lastCheckin = Date.distantPast
    private(set) var answeredBands = Set<Feature>()
    private var weights: [Feature: Double] = [:]
    private var declinedAt: Date?
    private let calendar: Calendar

    init(outcomes: [CallOutcome] = [], notifications: [EventEnd] = [], now: Date = .now, calendar: Calendar = .current) {
        self.calendar = calendar
        var samples: [Sample] = []
        for row in outcomes where row.at <= now {
            responses[row.response, default: 0] += 1
            if row.kind == CallKind.checkin.rawValue { lastCheckin = max(lastCheckin, row.at) }
            if row.response == .answered { answeredBands.insert(.band(calendar.component(.hour, from: row.at))) }
            samples.append(Sample(at: row.at, place: row.place, event: row.kind == CallKind.checkin.rawValue,
                                  accepted: row.response == .answered, strength: row.response == .timedOut ? 0.20 : 1,
                                  declined: row.response == .declined || row.response == .badTime))
        }
        for row in notifications where row.at <= now {
            notifiedEnds.insert(Int(row.at.timeIntervalSince1970 - EventEnd.delay))
            guard let reply = row.outcome(now: now) else { continue }
            if reply == .call { answeredBands.insert(.band(calendar.component(.hour, from: row.at))) }
            replies[reply, default: 0] += 1
            let strength = switch reply {
            case .call: 0.5
            case .add: 0.24
            case .none: 0.20
            case .ignored: 0.05
            }
            samples.append(Sample(at: row.at, event: true, accepted: reply == .call || reply == .add,
                                  strength: strength, notification: true))
        }
        for sample in samples.sorted(by: { $0.at < $1.at }) {
            let terms = features(at: sample.at, place: sample.place, event: sample.event, notification: sample.notification)
            let error = (sample.accepted ? 1.0 : 0) - probability(terms)
            for term in terms {
                let w = weight(term)
                let next = w + term.rate * sample.strength * (error - 0.2 * (w - term.prior))
                weights[term] = min(term == .recent ? 0 : 1.4, max(-1.4, next))
                counts[term, default: 0] += 1
            }
            if sample.declined { declinedAt = sample.at }
        }
    }

    func weight(_ feature: Feature) -> Double { weights[feature] ?? feature.prior }

    private func features(at: Date, place: PlaceLabel?, event: Bool, notification: Bool) -> [Feature] {
        var terms: [Feature] = [.base, .band(calendar.component(.hour, from: at))]
        if !notification { terms.append(.place(place)) }
        if event { terms.append(.event) }
        if let declinedAt, (0..<7200).contains(at.timeIntervalSince(declinedAt)) { terms.append(.recent) }
        return terms
    }

    private func probability(_ terms: [Feature]) -> Double {
        1 / (1 + exp(-terms.reduce(0.0) { $0 + weight($1) }))
    }

    func score(at: Date, place: PlaceLabel?) -> Double {
        probability(features(at: at, place: place, event: true, notification: false))
    }
}

/// `PUT /v1/calls/schedule` の本文。サーバーはこの規則から毎日の朝・夜を置き、予定とその前後を避ける。
/// 予定はタイトルを送らず時間帯だけ。位置と出やすさの記録は送らず、声かけの候補を選ぶのにだけ使う。
struct CallRules: Encodable, Equatable {
    struct Span: Encodable, Equatable {
        var start: Date
        var end: Date
    }

    var timeZone: String
    var morningMinutes: Int?
    var eveningMinutes: Int?
    var bedtimeMinutes: Int
    var busy: [Span]
    var avoidCalls: [Span] = []
    var checkinAfter: [Date]

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(timeZone, forKey: .timeZone)
        try container.encode(morningMinutes, forKey: .morningMinutes)
        try container.encode(eveningMinutes, forKey: .eveningMinutes)
        try container.encode(bedtimeMinutes, forKey: .bedtimeMinutes)
        try container.encode(busy, forKey: .busy)
        if !avoidCalls.isEmpty { try container.encode(avoidCalls, forKey: .avoidCalls) }
        try container.encode(checkinAfter, forKey: .checkinAfter)
    }

    private enum CodingKeys: String, CodingKey {
        case timeZone, morningMinutes, eveningMinutes, bedtimeMinutes, busy, avoidCalls, checkinAfter
    }
}

enum CallPlanner {
    static let busyDays = 7
    static let minimumEventForCheckin: TimeInterval = 3600

    static func awake(at date: Date, profile: ProfileDTO, calendar: Calendar, beforeBed: Int = 0) -> Bool {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        let minute = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
        return (minute < profile.wakeMinutes ? minute + 1440 : minute) < profile.bedtimeMinutes - beforeBed
    }

    static func rules(profile: ProfileDTO, events: [BusyInterval], now: Date, timing: CallTiming,
                      currentPlace: PlaceReading?, calendar: Calendar = .current, lifeBlocks: [LifeBlock] = []) -> CallRules {
        let horizon = now.addingTimeInterval(86_400)
        let quiet = LifeBlockSchedule.occurrences(of: lifeBlocks.filter(\.blocksCalls), in: now..<horizon.addingTimeInterval(3600))
        var candidates: [(end: Date, score: Double, unexplored: Bool)] = []
        for event in events where event.end.timeIntervalSince(event.start) >= minimumEventForCheckin {
            let end = event.end
            let at = end.addingTimeInterval(EventEnd.callDelay)
            guard at > now, end <= horizon, !timing.notifiedEnds.contains(Int(end.timeIntervalSince1970)),
                  awake(at: at, profile: profile, calendar: calendar, beforeBed: 60) else { continue }
            let until = at.addingTimeInterval(EventEnd.callDelay + 180)
            guard !quiet.contains(where: { $0.start < until && $0.end > end }),
                  !events.contains(where: { $0.start < until && $0.end > end }) else { continue }
            let score = timing.score(at: at, place: currentPlace?.current(at: at))
            let band = CallTiming.Feature.band(calendar.component(.hour, from: at))
            let unexplored = !timing.answeredBands.contains(band)
            guard score >= CallTiming.threshold,
                  at.timeIntervalSince(timing.lastCheckin) >= (unexplored ? 86_400 : 90 * 60) else { continue }
            candidates.append((end, score, unexplored))
        }
        candidates.sort { $0.score == $1.score ? $0.end < $1.end : $0.score > $1.score }
        var selected: [Date] = []
        var explored = false
        for candidate in candidates {
            guard !(candidate.unexplored && explored),
                  selected.allSatisfy({ abs($0.timeIntervalSince(candidate.end)) >= 90 * 60 }) else { continue }
            selected.append(candidate.end)
            explored = explored || candidate.unexplored
            if selected.count == 4 { break }
        }
        let times = LifeBlockSchedule.callBusy(calendarEvents: events, blocks: lifeBlocks, now: now)
        return CallRules(timeZone: calendar.timeZone.identifier,
                         morningMinutes: profile.morningCallMinutes,
                         eveningMinutes: profile.eveningCallMinutes,
                         bedtimeMinutes: profile.bedtimeMinutes,
                         busy: times.busy, avoidCalls: times.avoidCalls,
                         checkinAfter: selected)
    }
}
