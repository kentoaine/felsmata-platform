import Foundation
import Observation

@MainActor @Observable
final class PlaceSuggestions {
    var current: PlaceSuggestion?
    var replying: UUID?
    var replyFailed = false
    @ObservationIgnored var notifications = PlaceNotifications()
    @ObservationIgnored private(set) var revision = 0
    private let owner: UUID?
    private let defaults: UserDefaults
    private var key: String? { owner.map { "place.suggestions.\($0.uuidString)" } }
    @ObservationIgnored private var lastKind: PlaceKind?
    @ObservationIgnored private var lastEventEnd: Date?

    init(owner: UUID?, defaults: UserDefaults = .standard) {
        self.owner = owner
        self.defaults = defaults
        guard let key, let previous = defaults.dictionary(forKey: key) else { return }
        lastKind = (previous["kind"] as? String).flatMap(PlaceKind.init(rawValue:))
        lastEventEnd = previous["end"] as? Date
    }

    private func saveLastObservation() {
        guard let key else { return }
        var previous: [String: Any] = [:]
        previous["kind"] = lastKind?.rawValue
        previous["end"] = lastEventEnd
        defaults.set(previous, forKey: key)
    }

    func arrived(at kind: PlaceKind?, whenInUse: Bool) -> Bool {
        if whenInUse, kind == nil { return false }
        let next = whenInUse ? kind : nil
        guard lastKind != next else { return false }
        let changed = lastKind != nil && next != nil
        lastKind = next
        saveLastObservation()
        return changed
    }

    func claimEvent(_ end: Date) -> Bool {
        let time = Date(timeIntervalSince1970: end.timeIntervalSince1970.rounded(.down))
        guard time != lastEventEnd else { return false }
        lastEventEnd = time
        saveLastObservation()
        return true
    }

    func show(_ prompt: PlaceSuggestion) {
        current = prompt
        replyFailed = false
    }

    func dismiss(_ prompt: PlaceSuggestion) {
        guard current?.id == prompt.id else { return }
        current = nil
        replyFailed = false
        notifications.remove(prompt.owner)
    }

    func clear() {
        revision += 1
        if let key { defaults.removeObject(forKey: key) }
        if let owner = owner ?? current?.owner { notifications.remove(owner) }
        lastKind = nil
        lastEventEnd = nil
        current = nil
        replyFailed = false
    }
}

extension Store {
    func mutedTasks(at now: Date) -> Set<UUID> {
        let paused = replies.pausedTaskIDs(at: now)
        guard !paused.isEmpty else { return [] }
        return paused.subtracting(tasks.lazy.filter { paused.contains($0.id) && !$0.canPauseForToday(at: now) }.map(\.id))
    }

    func maySuggest(_ start: FocusReminders.Start, at now: Date) -> Bool {
        guard !MorningMute.read(database.owner, at: now).contains(start.taskID, start.nodeID) else { return false }
        guard !mutedTasks(at: now).contains(start.taskID), replies.restUntil(at: now) == nil else { return false }
        if let node = start.nodeID, waitingActions().contains(node) { return false }
        if let node = start.nodeID { return !replies.declinedActions(at: now).contains { $0.actionId == node } }
        return !replies.declinedWithin(task(start.taskID)?.actions ?? [], at: now)
    }

    var suggestionOwner: UUID? {
        guard canSharePlace, let user = profile?.userId, database.owner == nil || database.owner == user else { return nil }
        return user
    }

    func stopSharingPlaces() {
        focusTracker.forgetPlaces()
        placeSuggestions.clear()
    }

    func suggestOnActivation(whenInUse: Bool, now: Date = .now) async {
        let state = placeSuggestions
        guard let owner = suggestionOwner, !Task.isCancelled else { return }
        let revision = state.revision
        guard await state.notifications.enabled() else {
            if revision == state.revision { state.clear() }
            return
        }
        guard revision == state.revision, owner == suggestionOwner, !Task.isCancelled else { return }
        let arrived = state.arrived(at: sharedPlace(at: now)?.kind, whenInUse: whenInUse)
        if state.current == nil, let delivered = await state.notifications.delivered(owner),
           delivered.owner == suggestionOwner, revision == state.revision, state.current == nil, state.replying == nil {
            if maySuggest(delivered.start, at: now) { state.show(delivered) }
            else { state.notifications.remove(owner) }
        }
        guard !Task.isCancelled, revision == state.revision, owner == suggestionOwner else { return }
        if arrived { await suggestHere(.arrived, now: now) }
        guard sources.calendarAvailable(), revision == state.revision, owner == suggestionOwner else { return }
        let from = now.addingTimeInterval(-15 * 60)
        let recent = sources.events(from.addingTimeInterval(-1), now).filter {
            $0.noTaskOnly != true && $0.start < $0.end && $0.end >= from && $0.end <= now
        }
        if let end = recent.map(\.end).max() { await suggestHere(.eventEnded, now: now, eventEnd: end) }
    }

    func suggestHere(_ trigger: PlaceSuggestion.Trigger?, now: Date, eventEnd: Date? = nil) async {
        guard let trigger, !Task.isCancelled, let owner = suggestionOwner, replies.restUntil(at: now) == nil else { return }
        let state = placeSuggestions
        let revision = state.revision
        guard await state.notifications.enabled(), !Task.isCancelled, owner == suggestionOwner,
              state.revision == revision, let place = sharedPlace(at: now) ?? (trigger == .left ? PlaceTag(kind: .away) : nil)
        else { return }
        if let eventEnd {
            guard sources.calendarAvailable(), state.claimEvent(eventEnd) else { return }
        }
        let until = now.addingTimeInterval(TimeInterval(CallPlanner.busyDays * 86400))
        let upcoming = sources.calendarAvailable() ? sources.events(now, until) : []
        let next = upcoming.lazy.filter { $0.start > now && $0.end > $0.start && $0.noTaskOnly != true }.map(\.start).min()
        let paused = mutedTasks(at: now)
        let input = PlaceSuggestion.Input(now: now, trigger: trigger, place: place, nextEventAt: next,
                                          pausedTaskIds: paused.isEmpty ? nil : Array(paused))
        let response: PlaceSuggestionResponse? = await BackgroundSync.within(.seconds(5), fallback: nil) { [self] in
            guard owner == suggestionOwner, revision == state.revision else { return nil }
            return try? await api.send("POST", "/v1/place-suggestions", input, timeout: 5)
        }
        guard !Task.isCancelled, revision == state.revision, owner == suggestionOwner,
              let prompt = response?.prompt(owner: owner), maySuggest(prompt.start, at: now) else { return }
        state.show(prompt)
        do {
            try await state.notifications.deliver(prompt)
            if revision != state.revision || owner != suggestionOwner || !maySuggest(prompt.start, at: now) {
                state.notifications.remove(owner)
            }
        } catch {
            Self.logger.error("place_notification_failed")
        }
    }

    func respond(to prompt: PlaceSuggestion, with reaction: PlaceSuggestion.Reaction) async {
        let state = placeSuggestions
        guard prompt.owner == suggestionOwner, state.current == prompt, state.replying == nil, !Task.isCancelled else { return }
        guard maySuggest(prompt.start, at: sources.now()) else {
            state.dismiss(prompt)
            return
        }
        let revision = state.revision
        state.replying = prompt.id
        state.replyFailed = false
        defer { state.replying = nil }
        if reaction == .accepted {
            if focusTarget(from: prompt.start) == nil { await reloadTree(prompt.start.taskID) }
            guard !Task.isCancelled, prompt.owner == suggestionOwner, state.current == prompt, revision == state.revision else { return }
            guard focusTracker.canStart, !editingTrees.contains(prompt.start.taskID), focusTarget(from: prompt.start) != nil else {
                state.replyFailed = true
                return
            }
        }
        do {
            let reply = PlaceSuggestion.Reply(response: reaction)
            try await api.send("PATCH", "/v1/place-suggestions/\(prompt.id.uuidString)", reply)
        } catch APIClient.Failure.server(404, _) {
            state.dismiss(prompt)
            return
        } catch {
            if state.current?.id == prompt.id { state.replyFailed = true }
            return
        }
        guard !Task.isCancelled, prompt.owner == suggestionOwner, revision == state.revision else { return }
        state.dismiss(prompt)
        if reaction == .accepted { startFocus(from: prompt.start) }
    }
}
