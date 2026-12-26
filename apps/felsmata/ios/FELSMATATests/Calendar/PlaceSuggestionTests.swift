import Foundation
import GRDB
import Testing
import UserNotifications
@testable import FELSMATA

private actor SuggestionEndpoint {
    enum Mode { case offer, skip, missing, answered, offlineReply, provisional }

    let sample: SampleServer
    let mode: Mode
    let prompt: PlaceSuggestion
    private let beforeResponse: @Sendable () async -> Void
    private(set) var posts: [Data] = []
    private(set) var timeouts: [TimeInterval] = []
    private(set) var reactions: [String] = []

    init(sample: SampleServer, mode: Mode, prompt: PlaceSuggestion, beforeResponse: @escaping @Sendable () async -> Void) {
        self.sample = sample
        self.mode = mode
        self.prompt = prompt
        self.beforeResponse = beforeResponse
    }

    func respond(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, url.path.hasPrefix("/v1/place-suggestions") else {
            return try await sample.respond(to: request)
        }
        func reply(_ status: Int, _ json: [String: Any] = [:]) throws -> (Data, HTTPURLResponse) {
            let response = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
            return (status == 204 ? Data() : try JSONSerialization.data(withJSONObject: json), response)
        }
        let data = try #require(request.httpBody)
        if request.httpMethod == "POST", url.path == "/v1/place-suggestions" {
            posts.append(data)
            timeouts.append(request.timeoutInterval)
            await beforeResponse()
            if mode == .missing { return try reply(404) }
            if mode == .skip { return try reply(200, ["id": NSNull(), "suggestion": NSNull(), "skip": "quiet_hours"]) }
            var suggestion: [String: Any] = [
                "taskId": prompt.start.taskID.uuidString, "nodeId": NSNull(), "taskTitle": "作業", "title": "行動",
                "reason": "open_task", "notice": ["title": prompt.notice.title, "body": prompt.notice.body],
            ]
            if mode != .provisional { suggestion["nodeId"] = prompt.start.nodeID?.uuidString }
            return try reply(201, ["id": prompt.id.uuidString, "suggestion": suggestion, "skip": NSNull()])
        }
        #expect(request.httpMethod == "PATCH")
        #expect(UUID(uuidString: url.lastPathComponent) == prompt.id)
        let body = try JSONDecoder().decode([String: String].self, from: data)
        #expect(Set(body.keys) == ["response"])
        reactions.append(try #require(body["response"]))
        if mode == .offlineReply { throw APIClient.Failure.offline }
        return try reply(mode == .answered ? 404 : 204)
    }
}

@MainActor
private final class SuggestionFixture {
    let now = Date.now
    let owner = UUID()
    let task = UUID()
    let node = UUID()
    var events: [BusyInterval] = []
    var enabled = true
    var calendar = true
    var authorized = true
    var kind: PlaceLabel? = .other
    var delivered: [PlaceSuggestion] = []
    var removed: [UUID] = []
    let endpoint: SuggestionEndpoint
    let store: Store

    init(mode: SuggestionEndpoint.Mode = .offer, beforeResponse: @escaping @Sendable () async -> Void = {}) throws {
        let sample = SampleServer(now: now)
        let source = try #require(SampleData.store(server: sample))
        let prompt = PlaceSuggestion(id: UUID(), owner: owner, start: .init(taskID: task, nodeID: node),
                                     notice: .init(title: "いまの場所", body: "残り1個。作業「行動」を1つ。"))
        let endpoint = SuggestionEndpoint(sample: sample, mode: mode, prompt: prompt, beforeResponse: beforeResponse)
        self.endpoint = endpoint
        var api = source.api
        api.transport = { try await endpoint.respond($0) }
        var sources = source.sources
        let readings = Readings()
        sources.locationAvailable = { readings.fixture?.authorized == true }
        sources.calendarAvailable = { readings.fixture?.calendar == true }
        sources.currentPlace = {
            guard let fixture = readings.fixture, let kind = fixture.kind else { return nil }
            return PlaceReading(label: kind, measuredAt: fixture.now, name: "端末限定")
        }
        sources.events = { from, until in
            readings.fixture?.events.filter { $0.end > from && $0.start < until } ?? []
        }
        store = Store(api: api, database: source.database, sources: sources)
        readings.fixture = self
        store.placeSuggestions.notifications = PlaceNotifications(
            enabled: { [weak self] in self?.enabled == true },
            deliver: { [weak self] in self?.delivered.append($0) },
            delivered: { _ in nil },
            remove: { [weak self] in self?.removed.append($0) })
        store.profile = ProfileDTO(userId: owner, displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 420, metricSources: MetricSources(), onboardedAt: Timestamp.format(now),
                                   aiConsentVersion: AIConsent.currentVersion, aiConsentAt: Timestamp.format(now))
        let action = TaskNode(id: node, title: "行動", isAction: true, position: 0)
        store.tasks = [TaskItem(id: task, title: "作業", isPlannedToday: false, category: "",
                                statusIsDone: false, tree: TaskTree([action]))]
        store.isLoaded = true
    }

    private final class Readings {
        weak var fixture: SuggestionFixture?
    }

    func event(_ start: TimeInterval, _ end: TimeInterval) -> BusyInterval {
        BusyInterval(start: now.addingTimeInterval(start), end: now.addingTimeInterval(end), title: "端末の予定")
    }

    func post(_ index: Int = 0) async throws -> [String: Any] {
        let posts = await endpoint.posts
        let data = try #require(posts.dropFirst(index).first)
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
}

@MainActor
struct PlaceSuggestionTests {
    @Test func aPausedTaskCannotReturnFromAnOldPlaceOfferEvenAfterRelaunch() async throws {
        let fixture = try SuggestionFixture()
        let store = fixture.store
        await store.suggestHere(.arrived, now: fixture.now)
        let old = try #require(store.placeSuggestions.current)
        store.replies.setPaused(true, taskID: fixture.task, at: fixture.now)
        #expect(store.focusTarget(from: old.start) == nil)
        await store.respond(to: old, with: .accepted)
        #expect(store.focus == nil)
        #expect(store.placeSuggestions.current == nil)
        store.tasks = []
        await store.suggestHere(.arrived, now: fixture.now)
        let body = try await fixture.post(1)
        #expect((body["pausedTaskIds"] as? [String]) == [fixture.task.uuidString.lowercased()])
        #expect(store.placeSuggestions.current == nil)
        #expect(fixture.delivered == [old])
    }

    @Test func arrivalPostsKindAndNextStartAndUsesTheReturnedNotice() async throws {
        let fixture = try SuggestionFixture()
        fixture.events = [fixture.event(-60, 60), fixture.event(7200, 8000), fixture.event(3600, 5400)]
        await fixture.store.suggestHere(.arrived, now: fixture.now)
        let post = try await fixture.post()
        #expect(Set(post.keys) == ["now", "trigger", "place", "nextEventAt"])
        #expect(post["place"] as? [String: String] == ["kind": "other"])
        #expect(post["trigger"] as? String == "arrived")
        #expect(post["nextEventAt"] as? String == Timestamp.format(fixture.now.addingTimeInterval(3600)))
        #expect(await fixture.endpoint.timeouts == [5])
        let prompt = try #require(fixture.store.placeSuggestions.current)
        #expect(fixture.delivered == [prompt])
        let request = prompt.request
        #expect(request.content.title == "いまの場所")
        #expect(request.content.body == "残り1個。作業「行動」を1つ。")
        #expect(request.content.categoryIdentifier == "place-suggestion")
        #expect(PlaceSuggestion(request: request) == prompt)
        #expect(PlaceSuggestion.category.actions.map(\.title) == ["始める", "今はしない"])
        #expect(Set(request.content.userInfo.keys.compactMap { $0 as? String }) == ["id", "owner", "taskId", "nodeId"])
    }

    @Test func exitUsesKnownDestinationOrAwayAndOmitsUnpermittedCalendar() async throws {
        let fixture = try SuggestionFixture()
        fixture.calendar = false
        fixture.events = [fixture.event(1200, 3000)]
        fixture.kind = nil
        await fixture.store.suggestHere(.arrived, now: fixture.now)
        await fixture.store.suggestHere(.left, now: fixture.now)
        fixture.kind = .home
        await fixture.store.suggestHere(.left, now: fixture.now)
        let first = try await fixture.post()
        let second = try await fixture.post(1)
        #expect(first["trigger"] as? String == "left")
        #expect(first["place"] as? [String: String] == ["kind": "away"])
        #expect(first["nextEventAt"] == nil)
        #expect(second["place"] as? [String: String] == ["kind": "home"])
    }

    @Test func disabledNotificationsPermissionAndConsentNeverConsumeAProposal() async throws {
        let fixture = try SuggestionFixture()
        fixture.enabled = false
        await fixture.store.suggestHere(.arrived, now: fixture.now)
        fixture.enabled = true
        fixture.authorized = false
        await fixture.store.suggestHere(.left, now: fixture.now)
        fixture.authorized = true
        fixture.store.profile?.aiConsentAt = nil
        await fixture.store.suggestHere(.arrived, now: fixture.now)
        #expect(await fixture.endpoint.posts.isEmpty)
        #expect(fixture.delivered.isEmpty)
    }

    @Test func skipAndOlderServerStaySilent() async throws {
        for mode in [SuggestionEndpoint.Mode.skip, .missing] {
            let fixture = try SuggestionFixture(mode: mode)
            await fixture.store.suggestHere(.arrived, now: fixture.now)
            #expect(await fixture.endpoint.posts.count == 1)
            #expect(fixture.store.placeSuggestions.current == nil)
            #expect(!fixture.store.failed && fixture.delivered.isEmpty)
        }
    }

    @Test func regionWakeRequestsOnlyOnceAndAnOldServerStillRefreshesCallsAndPlan() async throws {
        let fixture = try SuggestionFixture(mode: .missing)
        let result = await BackgroundSync.run(now: fixture.now, suggestion: .arrived) { fixture.store }
        #expect(result == .newData)
        #expect(await BackgroundSync.run(now: fixture.now) { fixture.store } == .newData)
        #expect(await fixture.endpoint.posts.count == 1)
        let requests = await fixture.endpoint.sample.requests
        #expect(requests.filter { $0 == "POST /v1/plan/today" }.count == 2)
        #expect(requests.filter { $0 == "PUT /v1/calls/schedule" }.count == 2)
        #expect(fixture.delivered.isEmpty)
    }

    @Test(.timeLimit(.minutes(1))) func revokingConsentDiscardsEvenALateResponseAfterReenabling() async throws {
        let started = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let fixture = try SuggestionFixture {
            started.continuation.finish()
            for await _ in release.stream {}
        }
        let request = Task { await fixture.store.suggestHere(.arrived, now: fixture.now) }
        for await _ in started.stream {}
        fixture.store.profile?.aiConsentAt = nil
        fixture.store.profile?.aiConsentAt = Timestamp.format(fixture.now)
        release.continuation.finish()
        await request.value
        #expect(fixture.store.placeSuggestions.current == nil)
        #expect(fixture.delivered.isEmpty)
    }

    @Test func disablingNotificationsClearsAnOfferInsteadOfRestoringIt() async throws {
        let fixture = try SuggestionFixture()
        await fixture.store.suggestHere(.arrived, now: fixture.now)
        let state = fixture.store.placeSuggestions
        let prompt = try #require(state.current)
        state.notifications.delivered = { _ in prompt }
        fixture.enabled = false
        fixture.events = [fixture.event(-3600, -600)]
        await fixture.store.suggestOnActivation(whenInUse: true, now: fixture.now)
        #expect(state.current == nil)
        #expect(fixture.removed == [fixture.owner])
        #expect(await fixture.endpoint.posts.count == 1)
    }

    @Test func relaunchComparesTheLastValidKindAndSameEndOnlyForTheSameOwner() throws {
        let suite = "PlaceSuggestionTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let owner = UUID()
        let end = Date(timeIntervalSince1970: 1_800_000_000)
        let first = PlaceSuggestions(owner: owner, defaults: defaults)
        #expect(!first.arrived(at: .home, whenInUse: true))
        #expect(!first.arrived(at: nil, whenInUse: true))
        #expect(first.claimEvent(end.addingTimeInterval(0.1)))
        let restored = PlaceSuggestions(owner: owner, defaults: defaults)
        #expect(restored.arrived(at: .work, whenInUse: true))
        #expect(!restored.claimEvent(end))
        let other = PlaceSuggestions(owner: UUID(), defaults: defaults)
        #expect(!other.arrived(at: .other, whenInUse: true))
        #expect(other.claimEvent(end))
        restored.notifications.remove = { _ in }
        restored.clear()
        let cleared = PlaceSuggestions(owner: owner, defaults: defaults)
        #expect(!cleared.arrived(at: .home, whenInUse: true))
        #expect(cleared.claimEvent(end))
    }

    @Test func foregroundUsesOneChangeAndOneRecentEndWithoutRepeatingEither() async throws {
        let fixture = try SuggestionFixture()
        fixture.events = [fixture.event(-3600, -901), fixture.event(60, 120)]
        await fixture.store.suggestOnActivation(whenInUse: true, now: fixture.now)
        #expect(await fixture.endpoint.posts.isEmpty)
        fixture.kind = .work
        await fixture.store.suggestOnActivation(whenInUse: true, now: fixture.now)
        await fixture.store.suggestOnActivation(whenInUse: true, now: fixture.now)
        fixture.events += [fixture.event(-1200, -420), fixture.event(-1800, -300)]
        fixture.kind = .home
        await fixture.store.suggestOnActivation(whenInUse: false, now: fixture.now)
        await fixture.store.suggestOnActivation(whenInUse: false, now: fixture.now)
        #expect(await fixture.endpoint.posts.count == 2)
        #expect(try await fixture.post()["trigger"] as? String == "arrived")
        #expect(try await fixture.post(1)["trigger"] as? String == "event_ended")
    }

    @Test func determiningInitialRegionStateDoesNotProduceAnArrival() throws {
        let fixture = PlaceHistoryTests()
        let db = try LocalDatabase(path: nil)
        try db.labelPlace(fixture.point(0), as: .work, now: fixture.now)
        let places = try db.savedPlaces()
        let region = try #require(places.first?.regionID)
        let state = try #require(PlaceCrossing(identifier: region, entered: true, stateCheck: true))
        let arrival = try #require(PlaceCrossing(identifier: region, entered: true))
        let exit = try #require(PlaceCrossing(identifier: region, entered: false))
        let visits = PlaceVisits()
        #expect(visits.accept(state, authorized: true, places: places))
        #expect(state.suggestion == nil)
        #expect(visits.accept(arrival, authorized: true, places: places))
        #expect(!visits.accept(arrival, authorized: true, places: places))
        #expect(arrival.suggestion == .arrived)
        #expect(exit.suggestion == .left)
    }

    @Test func eventResponseHonorsNoneAndDismissAndDoesNotRepeatOnActivation() async throws {
        #expect(!EventEnd.requestsSuggestion(reply: .none, opened: false))
        #expect(!EventEnd.requestsSuggestion(reply: .ignored, opened: false))
        #expect(EventEnd.requestsSuggestion(reply: .ignored, opened: true))
        #expect(EventEnd.requestsSuggestion(reply: .call, opened: false))
        let fixture = try SuggestionFixture()
        let event = fixture.event(-3600, -300)
        fixture.events = [event]
        let row = EventEnd(at: event.end.addingTimeInterval(EventEnd.delay))
        try await fixture.store.database.queue.write { db in try row.insert(db) }
        await fixture.store.suggestAfterReply(id: row.id, reply: .add, opened: false)
        await fixture.store.suggestOnActivation(whenInUse: true, now: .now)
        #expect(await fixture.endpoint.posts.count == 1)
        #expect(try await fixture.post()["trigger"] as? String == "event_ended")
    }

    @Test func acceptedProposalStartsItsActionIncludingANullNodeFallback() async throws {
        for mode in [SuggestionEndpoint.Mode.offer, .provisional] {
            let fixture = try SuggestionFixture(mode: mode)
            let store = fixture.store
            await store.suggestHere(.arrived, now: fixture.now)
            let prompt = try #require(store.placeSuggestions.current)
            await store.respond(to: prompt, with: .accepted)
            #expect(await fixture.endpoint.reactions == ["accepted"])
            #expect(store.focus == FocusTarget(taskID: fixture.task, nodeID: fixture.node))
            #expect(store.placeSuggestions.current == nil)
            #expect(fixture.removed == [fixture.owner])
            store.handleFocus(.stop)
            await store.focusTracker.flush()?.value
        }
    }

    @Test func declineAndOtherOwnersDoNotStartFocus() async throws {
        let fixture = try SuggestionFixture()
        let store = fixture.store
        await store.suggestHere(.arrived, now: fixture.now)
        let prompt = try #require(store.placeSuggestions.current)
        let other = PlaceSuggestion(id: prompt.id, owner: UUID(), start: prompt.start, notice: prompt.notice)
        await store.respond(to: other, with: .accepted)
        #expect(await fixture.endpoint.reactions.isEmpty)
        await store.respond(to: prompt, with: .declined)
        await store.respond(to: prompt, with: .accepted)
        #expect(await fixture.endpoint.reactions == ["declined"])
        #expect(store.focus == nil && store.placeSuggestions.current == nil)
    }

    @Test func aSecondActionCannotInterruptAnExistingSession() async throws {
        let fixture = try SuggestionFixture()
        let store = fixture.store
        await store.suggestHere(.arrived, now: fixture.now)
        let prompt = try #require(store.placeSuggestions.current)
        store.startFocus(from: prompt.start)
        let original = try #require(store.focusTracker.session?.id)
        await store.respond(to: prompt, with: .accepted)
        #expect(store.focusTracker.session?.id == original)
        #expect(await fixture.endpoint.reactions.isEmpty)
        #expect(store.placeSuggestions.replyFailed)
        store.handleFocus(.stop)
        await store.focusTracker.flush()?.value
    }

    @Test func alreadyAnsweredAndOfflineRepliesDoNotStartFocus() async throws {
        for mode in [SuggestionEndpoint.Mode.answered, .offlineReply] {
            let fixture = try SuggestionFixture(mode: mode)
            let store = fixture.store
            await store.suggestHere(.arrived, now: fixture.now)
            let prompt = try #require(store.placeSuggestions.current)
            await store.respond(to: prompt, with: .accepted)
            #expect(store.focus == nil)
            #expect(store.placeSuggestions.replyFailed == (mode == .offlineReply))
            #expect((store.placeSuggestions.current == nil) == (mode == .answered))
        }
    }
}
