import Foundation

struct FocusSessionLog: Codable, Equatable {
    private static let timestamp = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    /// 計画に分数が無いときの長さ。
    static let focusMinutes = 25
    static let focusSeconds = TimeInterval(focusMinutes * 60)
    static let allowedMinutes = 1...180
    /// 分けられる行動を、続けて取り組む上限。
    static let partMinutes = 50
    static let breakSeconds: TimeInterval = 5 * 60
    static let quietWhileWaiting = focusSeconds + breakSeconds
    static let maximumSession: TimeInterval = 4 * 3600
    static let deliveryWindow: TimeInterval = 24 * 3600

    enum Outcome: String, Codable, CaseIterable {
        case timerDone = "timer_done"
        case actionDone = "action_done"
        case stopped, abandoned
    }

    enum Phase: String, Codable {
        case working, paused, focusEnded, resting, breakEnded, completed
    }

    enum Event {
        case tick, pause, resume, done, stop, takeBreak, continueFocus, abandon
    }

    struct Entry: Codable, Equatable {
        let taskId: UUID
        let nodeId: UUID
        let plannedMinutes: Int
        let startedAt: String
        var place: PlaceTag?
        var endedAt: String?
        var pausedSeconds: Int?
        var endReason: Outcome?

        func expired(at now: Date) -> Bool {
            guard let start = try? Date(startedAt, strategy: FocusSessionLog.timestamp) else { return true }
            return now.timeIntervalSince(start) > FocusSessionLog.deliveryWindow
        }
    }

    struct Upload: Encodable {
        private let entry: Entry

        init(entry: Entry, sharePlace: Bool = false) {
            var body = entry
            if !sharePlace { body.place = nil }
            self.entry = body
        }

        private enum CodingKeys: String, CodingKey { case stepId, completed }

        func encode(to encoder: Encoder) throws {
            try entry.encode(to: encoder)
            var legacy = encoder.container(keyedBy: CodingKeys.self)
            try legacy.encode(entry.nodeId, forKey: .stepId)
            try legacy.encode(entry.endReason == .actionDone, forKey: .completed)
        }
    }

    struct Titles: Codable, Equatable {
        let task: String
        let action: String
    }

    struct Session: Codable, Equatable, Identifiable {
        let id: UUID
        let target: FocusTarget
        let titles: Titles?
        let startedAt: Date
        var place: PlaceTag?
        /// この集中で決めた長さと、行動に続きがあるか。分数を持たない古い記録は既定の長さで読む。
        var plannedMinutes: Int?
        var more: Bool?
        var phase = Phase.working
        var pausedAt: Date?
        var pausedDuration: TimeInterval = 0
        var restUntil: Date?
        var needsActionSave = false

        var minutes: Int { plannedMinutes ?? focusMinutes }
        var seconds: TimeInterval { TimeInterval(minutes * 60) }
        var focusUntil: Date { startedAt.addingTimeInterval(seconds + pausedDuration) }
        var limit: Date { startedAt.addingTimeInterval(maximumSession) }
        var deadline: Date? {
            switch phase {
            case .working: min(focusUntil, limit)
            case .resting: restUntil
            default: nil
            }
        }

        var avoidCallsUntil: Date? {
            switch phase {
            case .working, .resting: return deadline
            case .paused: return pausedAt.map { min(limit, $0.addingTimeInterval(quietWhileWaiting)) }
            case .focusEnded: return focusUntil.addingTimeInterval(quietWhileWaiting)
            case .breakEnded: return restUntil?.addingTimeInterval(quietWhileWaiting)
            case .completed: return nil
            }
        }

        func remaining(at now: Date) -> Int {
            let value: TimeInterval
            switch phase {
            case .working, .paused:
                value = min(seconds, min(focusUntil, limit).timeIntervalSince(pausedAt ?? now))
            case .resting:
                value = min(breakSeconds, restUntil?.timeIntervalSince(now) ?? 0)
            default: return 0
            }
            return Int(max(0, value.rounded(.up)))
        }

        var opening: Entry {
            Entry(taskId: target.taskID, nodeId: target.nodeID, plannedMinutes: minutes,
                  startedAt: startedAt.formatted(FocusSessionLog.timestamp), place: place)
        }

        func closing(_ reason: Outcome, at end: Date) -> Entry {
            let until = min(limit, max(startedAt, end))
            let paused = pausedDuration + (pausedAt.map { max(0, until.timeIntervalSince($0)) } ?? 0)
            var entry = opening
            entry.endedAt = until.formatted(FocusSessionLog.timestamp)
            entry.pausedSeconds = Int(min(paused, until.timeIntervalSince(startedAt)))
            entry.endReason = reason
            return entry
        }
    }

    private(set) var session: Session?
    private(set) var pending: [Entry] = []
    private(set) var lastStart: Date?

    var canStart: Bool { session == nil || (session?.phase == .completed && session?.needsActionSave == false) }

    mutating func start(_ target: FocusTarget, titles: Titles? = nil, at now: Date, place: PlaceTag? = nil,
                        minutes: Int = focusMinutes, more: Bool = false) {
        guard canStart else { return }
        // 同一ユーザーの開始時刻が記録のキー。連続して開始したときも別の記録にする。
        let start: Date
        if let lastStart, lastStart.timeIntervalSince(now) < 300 {
            start = max(now, lastStart.addingTimeInterval(0.002))
        } else {
            start = now
        }
        let length = min(max(minutes, Self.allowedMinutes.lowerBound), Self.allowedMinutes.upperBound)
        let active = Session(id: UUID(), target: target, titles: titles, startedAt: start, place: place,
                             plannedMinutes: length, more: more)
        session = active
        lastStart = start
        pending.append(active.opening)
    }

    mutating func apply(_ event: Event, at now: Date, nextPlace: PlaceTag? = nil) {
        advance(to: now)
        guard var active = session else { return }
        switch event {
        case .tick: return
        case .pause:
            guard active.phase == .working else { return }
            active.pausedAt = max(active.startedAt, now)
            active.phase = .paused
        case .resume:
            guard active.phase == .paused, let pausedAt = active.pausedAt else { return }
            active.pausedDuration += max(0, now.timeIntervalSince(pausedAt))
            active.pausedAt = nil
            active.phase = .working
        case .takeBreak:
            guard active.phase == .focusEnded else { return }
            active.phase = .resting
            active.restUntil = now.addingTimeInterval(Self.breakSeconds)
        case .continueFocus:
            guard active.phase == .breakEnded else { return }
            session = nil
            start(active.target, titles: active.titles, at: now, place: nextPlace, minutes: active.minutes, more: active.more == true)
            return
        case .done:
            guard active.phase == .working || active.phase == .paused || active.phase == .focusEnded else { return }
            if active.phase == .working || active.phase == .paused {
                pending.append(active.closing(.actionDone, at: now))
            }
            active.phase = .completed
            active.needsActionSave = true
        case .stop, .abandon:
            if active.phase == .working || active.phase == .paused {
                pending.append(active.closing(event == .stop ? .stopped : .abandoned, at: now))
            }
            session = nil
            return
        }
        session = active
    }

    private mutating func advance(to now: Date) {
        guard let active = session else { return }
        switch active.phase {
        case .working where active.focusUntil <= active.limit && now >= active.focusUntil:
            pending.append(active.closing(.timerDone, at: active.focusUntil))
            session?.phase = .focusEnded
        case .working where now >= active.limit, .paused where now >= active.limit:
            pending.append(active.closing(.abandoned, at: active.limit))
            session = nil
        case .resting where now >= (active.restUntil ?? now):
            session?.phase = .breakEnded
        default: break
        }
    }

    mutating func confirmCompletion(id: UUID) {
        guard session?.id == id else { return }
        session?.needsActionSave = false
    }

    mutating func remove(_ entry: Entry) {
        pending.removeAll { $0.startedAt == entry.startedAt && $0.endedAt == entry.endedAt }
    }

    mutating func forgetPlaces() {
        session?.place = nil
        for index in pending.indices { pending[index].place = nil }
    }
}
