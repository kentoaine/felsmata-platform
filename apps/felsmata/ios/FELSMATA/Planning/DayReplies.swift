import Foundation
import Observation

/// 「今やること」への返事。計画日の間だけ端末に置き、計画の作り直しに使う。
@MainActor @Observable
final class DayReplies {
    enum Feeling: Codable, Equatable {
        case tired(at: Date)
        case exhausted(at: Date)
        case usual, good

        var tiredAt: Date? {
            switch self {
            case .tired(let at), .exhausted(let at): at
            case .usual, .good: nil
            }
        }
    }

    struct Declined: Codable, Equatable {
        let actionId: UUID
        let until: Date
    }

    struct Today: Codable, Equatable {
        var day = ""
        var declined: [Declined] = []
        var pausedTasks: Set<UUID>?
        /// 「今日はここまで」で声かけを止めた、タスクごとの行動。
        var withdrawnStarts: [UUID: UUID]?
        var deferredTeamOffers: Set<UUID>?
        var askedAboutStarts: Set<UUID>?
        var lighterUntil: Date?
        var feeling: Feeling?
        var feelingAt: Date?
    }

    /// 断る・軽くするが続く長さ。
    static let replyDuration: TimeInterval = 60 * 60
    /// 「疲れた」の直後に休む長さ。
    static let restAfterTired: TimeInterval = 15 * 60

    private(set) var today = Today()
    private(set) var queue: [Reaction] = []
    private(set) var confirmedBriefs: [UUID: Data] = [:]
    /// 理由を選べるように、まだ送らずに持っている「今は無理」。
    private(set) var awaitingReason: Reaction?
    var startPrompt: StartPrompt?
    /// 計画を作り直しているあいだ、押した時のカードを動かさない。
    var held: NowCard?
    var note: String? { didSet { lastPause = nil } }
    var lastPause: UUID?
    var answering: String?
    var answerFailed = false
    @ObservationIgnored var sending: Task<Void, Never>?
    @ObservationIgnored var withdrawing: Task<String?, Never>?
    private let key: String?
    private let defaults: UserDefaults

    private struct Saved: Codable {
        var today: Today
        var queue: [Reaction]
        var awaitingReason: Reaction?
        var confirmedBriefs: [UUID: Data]?
    }

    init(owner: UUID?, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        key = owner.map { "day.replies.\($0.uuidString)" }
        guard let key, let data = defaults.data(forKey: key),
              let saved = try? JSONDecoder().decode(Saved.self, from: data) else { return }
        today = saved.today
        confirmedBriefs = saved.confirmedBriefs ?? [:]
        queue = saved.queue + [saved.awaitingReason].compactMap { $0 }
    }

    private func save() {
        guard let key else { return }
        let saved = Saved(today: today, queue: queue, awaitingReason: awaitingReason, confirmedBriefs: confirmedBriefs)
        if let data = try? JSONEncoder().encode(saved) { defaults.set(data, forKey: key) }
    }

    func accept(_ prompt: ConfirmationQueue.BriefPrompt, openTasks: Set<UUID>) {
        confirmedBriefs = confirmedBriefs.filter { openTasks.contains($0.key) }
        confirmedBriefs[prompt.taskID] = prompt.id
        save()
    }

    /// 計画日が変わっていれば、昨日の返事を消す。
    func enter(_ now: Date) {
        let day = Timestamp.planDay(now)
        guard today.day != day else { return }
        releaseReason()
        today = Today(day: day)
        startPrompt = nil
        note = nil
        save()
    }

    func askAboutStart(_ target: FocusTarget, at now: Date, afterDecline: Bool = false) {
        enter(now)
        var asked = today.askedAboutStarts ?? []
        guard asked.insert(target.nodeID).inserted else { return }
        today.askedAboutStarts = asked
        startPrompt = StartPrompt(target: target, afterDecline: afterDecline)
        save()
    }

    func declinedActions(at now: Date) -> [Declined] {
        guard today.day == Timestamp.planDay(now) else { return [] }
        return today.declined.filter { $0.until > now }
    }

    func declinedWithin(_ nodes: [TaskNode], at date: Date) -> Bool {
        let declined = declinedActions(at: date)
        return declined.contains { item in nodes.contains { $0.id == item.actionId && !$0.done } }
    }

    func pausedTaskIDs(at now: Date) -> Set<UUID> {
        today.day == Timestamp.planDay(now) ? today.pausedTasks ?? [] : []
    }

    func deferredTeamOffers(at now: Date) -> Set<UUID> {
        today.day == Timestamp.planDay(now) ? today.deferredTeamOffers ?? [] : []
    }

    func deferTeamOffer(_ id: UUID, at now: Date) {
        enter(now)
        today.deferredTeamOffers = deferredTeamOffers(at: now).union([id])
        save()
    }

    func isPaused(_ task: TaskItem, at now: Date) -> Bool {
        pausedTaskIDs(at: now).contains(task.id) && task.canPauseForToday(at: now)
    }

    func setPaused(_ paused: Bool, taskID: UUID, at now: Date) {
        enter(now)
        var ids = today.pausedTasks ?? []
        if paused { ids.insert(taskID) } else { ids.remove(taskID) }
        today.pausedTasks = ids.isEmpty ? nil : ids
        save()
    }

    func setWithdrawnStart(_ actionID: UUID, of taskID: UUID, at now: Date) {
        enter(now)
        today.withdrawnStarts = (today.withdrawnStarts ?? [:]).merging([taskID: actionID]) { $1 }
        save()
    }

    func withdrawnStart(of taskID: UUID, at now: Date) -> UUID? {
        today.day == Timestamp.planDay(now) ? today.withdrawnStarts?[taskID] : nil
    }

    func exclusions(for tasks: [TaskItem], at now: Date) -> [Declined] {
        let prior = declinedActions(at: now)
        guard today.pausedTasks != nil, let end = LifeBlockSchedule.planWindow(now: now)?.upperBound else { return prior }
        let paused = tasks.filter { isPaused($0, at: now) }.flatMap { $0.actions.filter { !$0.done }.map(\.id) }
        let ids = Set(paused)
        return prior.filter { !ids.contains($0.actionId) } + paused.map { Declined(actionId: $0, until: end) }
    }

    func lighterUntil(at now: Date) -> Date? {
        guard today.day == Timestamp.planDay(now), let until = today.lighterUntil, until > now else { return nil }
        return until
    }

    func feeling(at now: Date) -> Feeling? {
        today.day == Timestamp.planDay(now) ? today.feeling : nil
    }

    func tiredAt(at now: Date) -> Date? {
        feeling(at: now)?.tiredAt
    }

    func restUntil(at now: Date) -> Date? {
        guard let until = tiredAt(at: now)?.addingTimeInterval(Self.restAfterTired), until > now else { return nil }
        return until
    }

    func decline(_ actionId: UUID, now: Date, until: Date? = nil) {
        enter(now)
        today.declined.removeAll { $0.actionId == actionId || $0.until <= now }
        today.declined.append(Declined(actionId: actionId, until: until ?? now.addingTimeInterval(Self.replyDuration)))
        save()
    }

    func lighten(now: Date) {
        enter(now)
        today.lighterUntil = now.addingTimeInterval(Self.replyDuration)
        save()
    }

    func feel(_ feeling: Feeling, now: Date) {
        enter(now)
        today.feeling = feeling
        today.feelingAt = CapacitySignals.enabled ? now : nil
        save()
    }

    // MARK: - サーバーへ送る返事

    func add(_ reaction: Reaction) {
        releaseReason()
        note = nil
        if reaction.kind == .notNow { awaitingReason = reaction } else { queue.append(reaction) }
        save()
    }

    func releaseReason(_ reason: Reaction.Reason? = nil) {
        guard var reaction = awaitingReason else { return }
        reaction.reason = reason
        awaitingReason = nil
        queue.append(reaction)
        save()
    }

    /// 端末に置いた返事を消す。
    func clear() {
        today = Today()
        confirmedBriefs = [:]
        queue = []
        awaitingReason = nil
        startPrompt = nil
        note = nil
        if let key { defaults.removeObject(forKey: key) }
    }

    func remove(_ reaction: Reaction) {
        queue.removeAll { $0.eventId == reaction.eventId }
        save()
    }
}

/// `POST /v1/recommendations/reactions` の本文。送り直しても `eventId` は変えない。
struct Reaction: Codable, Equatable {
    enum Kind: String, Codable {
        case started, lighter
        case notNow = "not_now"
    }

    enum Reason: String, Codable {
        case noTime = "no_time"
        case wrongPlace = "wrong_place"
        case notFeeling = "not_feeling"
    }

    var eventId = UUID()
    let actionId: UUID
    let taskId: UUID
    let kind: Kind
    var reason: Reason?
    let plannedMinutes: Int
    let at: Date

    init(_ kind: Kind, to piece: DayDecision.Piece, at now: Date) {
        self.init(kind, for: piece.target, minutes: piece.minutes, at: now)
    }

    init(_ kind: Kind, for target: FocusTarget, minutes: Int, at now: Date) {
        actionId = target.nodeID
        taskId = target.taskID
        self.kind = kind
        plannedMinutes = minutes
        at = now
    }
}
