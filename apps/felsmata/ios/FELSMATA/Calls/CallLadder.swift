import Foundation
import Observation

enum CallIntensity: String, Codable, CaseIterable {
    case proactive, normal, gentle

    var label: String {
        switch self {
        case .proactive: "積極的"
        case .normal: "ふつう"
        case .gentle: "控えめ"
        }
    }
}

@MainActor @Observable
final class CallPrompts {
    enum ResumeStatus { case idle, sending, failed }

    enum Choice: Codable, Equatable {
        case undecided, off, on(CallIntensity)
    }

    private struct Preferences: Codable {
        var choice = Choice.undecided
        var quietDate: String?
        var deviceId = UUID()
    }

    private let key: String?
    private let defaults: UserDefaults
    private var preferences: Preferences {
        didSet {
            if let key, let data = try? JSONEncoder().encode(preferences) { defaults.set(data, forKey: key) }
        }
    }
    private(set) var syncFailed = false
    var resumeStatus = ResumeStatus.idle
    let retry = FocusRetry()

    init(owner: UUID?, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        key = owner.map { "call.prompts.\($0.uuidString)" }
        if let data = key.flatMap(defaults.data(forKey:)), let stored = try? JSONDecoder().decode(Preferences.self, from: data) {
            preferences = stored
        } else {
            preferences = Preferences()
            if let key, let data = try? JSONEncoder().encode(preferences) { defaults.set(data, forKey: key) }
        }
    }

    var deviceId: UUID { preferences.deviceId }
    var choice: Choice { preferences.choice }
    var intensity: CallIntensity? {
        if case .on(let value) = choice { return value }
        return nil
    }

    func needsNotice(_ profile: ProfileDTO?) -> Bool {
        choice == .undecided && profile?.ringsForCalls == true && profile?.onboardedAt != nil
    }

    func choose(_ intensity: CallIntensity?) {
        preferences.choice = intensity.map(Choice.on) ?? .off
    }

    func isQuiet(at now: Date) -> Bool { preferences.quietDate == Timestamp.day(now) }

    func setQuiet(_ quiet: Bool, at now: Date) {
        preferences.quietDate = quiet ? Timestamp.day(now) : nil
        resumeStatus = .idle
    }

    func didSync(_ success: Bool) {
        syncFailed = !success
        if success { retry.reset() }
    }
}

struct CallLadder: Encodable, Equatable {
    struct Block: Encodable, Equatable {
        struct Milestone: Encodable, Equatable {
            let latestDay: String
            let slackDays: Int
        }

        let actionId: UUID
        let taskId: UUID
        let start: Int64
        let mustToday: Bool
        let agreed: Bool
        let milestone: Milestone?
    }

    struct Outlook: Encodable, Equatable {
        let taskId: UUID
        let todayMinutes: Int
        let dueAt: Int64
        let outlook: DayDecision.Outlook.Level
    }

    struct Plan: Encodable, Equatable {
        let date: String
        let blocks: [Block]
        let outlooks: [Outlook]

        init(_ day: DayPlanDTO, tasks: [TaskItem], excluding: Set<UUID>) {
            date = day.date
            let decision = day.decision ?? DayDecision(legacy: day)
            let open = Dictionary(uniqueKeysWithValues: tasks.filter { !$0.isDone }.map { ($0.id, $0) })
            var minutes: [UUID: Int] = [:]
            var seen = Set<UUID>()
            var placed: [Block] = []
            for piece in decision.blocks.sorted(by: { $0.start < $1.start }) {
                guard let task = open[piece.taskId], task.pendingAction(piece.actionId) != nil,
                      !excluding.contains(piece.actionId), piece.end > piece.start,
                      let start = Self.epoch(piece.start), Timestamp.planDay(piece.startDate) == date else { continue }
                guard let duration = Int(exactly: ((piece.end - piece.start) / 60_000).rounded()), (1...1500).contains(duration) else { continue }
                minutes[piece.taskId, default: 0] += duration
                guard seen.insert(piece.actionId).inserted, placed.count < 200 else { continue }
                let goals = task.tree.expandedGoals(for: piece.actionId)
                let milestone = decision.milestones.first {
                    $0.taskId == piece.taskId && goals.contains($0.goalId) && $0.slackDays >= 0
                        && Timestamp.date(day: $0.latestDay, calendar: Timestamp.planCalendar)
                            .map { Timestamp.day($0, calendar: Timestamp.planCalendar) } == $0.latestDay
                }
                placed.append(Block(actionId: piece.actionId, taskId: piece.taskId, start: start,
                                    mustToday: piece.reasons.contains { $0.kind == .mustToday }, agreed: piece.agreed,
                                    milestone: milestone.map { .init(latestDay: $0.latestDay, slackDays: $0.slackDays) }))
            }
            blocks = placed
            outlooks = Array(decision.outlooks.compactMap { row -> Outlook? in
                guard open[row.taskId] != nil, let dueAt = Self.epoch(row.dueAt) else { return nil }
                return Outlook(taskId: row.taskId, todayMinutes: min(1500, minutes[row.taskId, default: 0]),
                               dueAt: dueAt, outlook: row.outlook)
            }.prefix(200))
        }

        private static func epoch(_ value: Double) -> Int64? {
            guard (0...253_402_300_799_999).contains(value) else { return nil }
            return Int64(value)
        }
    }

    let intensity: CallIntensity
    let quietDate: String?
    let beforeEventDeviceId: UUID
    let plan: Plan?
}

extension Store {
    var sharesCallPlan: Bool {
        guard !schedulingStopped, let profile, profile.ringsForCalls, profile.onboardedAt != nil,
              database.owner == nil || profile.userId == database.owner else { return false }
        return callPrompts.intensity != nil
    }

    func addCallPrompts(to rules: inout CallRules, now: Date) {
        let quiet = callPrompts.isQuiet(at: now)
        if profile?.ringsForCalls == true, let end = focusTracker.session?.avoidCallsUntil {
            rules.avoid(from: now, until: end)
        }
        guard sharesCallPlan, let intensity = callPrompts.intensity else {
            if quiet, let end = Timestamp.localCalendar.dateInterval(of: .day, for: now)?.end {
                rules.avoid(from: now, until: end)
            }
            return
        }
        let excluded = Set(replies.exclusions(for: tasks, at: now).map(\.actionId))
        let shared = startCallPlan(at: now).map { CallLadder.Plan($0, tasks: tasks, excluding: excluded) }
        rules.ladder = CallLadder(intensity: intensity, quietDate: quiet ? Timestamp.day(now) : nil,
                                  beforeEventDeviceId: callPrompts.deviceId, plan: shared)
        for index in rules.busy.indices {
            let start = rules.busy[index].start
            let lead = lifeBlocks.compactMap { block -> Int? in
                guard block.isValid, case .event(let window) = block.schedule,
                      window.direction == .before, window.matches(start, calendar: Timestamp.planCalendar) else { return nil }
                return window.minutes
            }.max()
            rules.busy[index].prepareAt = lead.map { start.addingTimeInterval(-Double($0 * 60)) }
        }
    }
}

private extension CallRules {
    mutating func avoid(from now: Date, until end: Date) {
        guard end > now else { return }
        var span = Span(start: now, end: end)
        while let first = avoidCalls.first, first.start <= span.end || avoidCalls.count >= LifeBlockSchedule.maxBusy {
            span.start = min(span.start, first.start)
            span.end = max(span.end, first.end)
            avoidCalls.removeFirst()
        }
        avoidCalls.insert(span, at: 0)
    }
}
