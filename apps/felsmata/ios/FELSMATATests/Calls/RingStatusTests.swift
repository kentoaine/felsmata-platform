import Foundation
import Testing
import XCTest
@testable import FELSMATA

struct RingStatusTests {
    private let clock: (Date) -> String = { _ in "12:04" }

    @Test func registrationNeedsBothATokenAndAStore() {
        let state = PushRegistration.unregistered
        #expect(!state.shouldSend(token: nil, hasStore: true, serverDevice: false))
        #expect(!state.shouldSend(token: "", hasStore: true, serverDevice: false))
        #expect(!state.shouldSend(token: "aa", hasStore: false, serverDevice: false))
    }

    @Test func firstRegistrationAndFailedRegistrationAreSent() {
        #expect(PushRegistration.unregistered.shouldSend(token: "aa", hasStore: true))
        #expect(PushRegistration.failed(reason: "通信できない").shouldSend(token: "aa", hasStore: true))
    }

    @Test func failedUnregistrationAllowsRegistrationWhenATokenArrives() {
        let state = PushRegistration.unregisterFailed(reason: "通信できない")
        #expect(!state.shouldSend(token: nil, hasStore: true))
        #expect(state.shouldSend(token: "aa", hasStore: true))
    }

    @Test func registrationRenewsWhenTheTokenChangesOrTheServerLostIt() {
        let now = Date.now
        let state = PushRegistration.registered(token: "aa", at: now)
        #expect(state.shouldSend(token: "bb", hasStore: true, serverDevice: true, now: now))
        #expect(state.shouldSend(token: "aa", hasStore: true, serverDevice: false, now: now))
        #expect(!state.shouldSend(token: "aa", hasStore: true, serverDevice: true, now: now))
    }

    @Test func registrationRenewsAtTwelveHoursSinceSuccess() {
        let registeredAt = Date(timeIntervalSince1970: 0)
        let state = PushRegistration.registered(token: "aa", at: registeredAt)
        let renewal = registeredAt.addingTimeInterval(12 * 3600)
        #expect(!state.shouldSend(token: "aa", hasStore: true, now: renewal.addingTimeInterval(-1)))
        #expect(state.shouldSend(token: "aa", hasStore: true, now: renewal))
        #expect(state.shouldSend(token: "aa", hasStore: true, now: renewal.addingTimeInterval(1)))
    }

    @Test func registrationShowsTheTimeOfSuccessOrTheReasonForFailure() {
        #expect(PushRegistration.unregistered.note() == "このiPhoneは未登録")
        let registered = PushRegistration.registered(token: "aa", at: .now)
        #expect(registered.note(clock: clock) == "このiPhoneの登録 12:04 済み")
        let failed = PushRegistration.failed(reason: "通信できない")
        #expect(failed.note() == "このiPhoneの登録に失敗（通信できない）")
        let unregisterFailed = PushRegistration.unregisterFailed(reason: "通信できない")
        #expect(unregisterFailed.note() == "このiPhoneの登録の解除に失敗（通信できない）")
    }

    private func status(_ json: String) throws -> RingStatus {
        try APIClient.decoder.decode(RingStatus.self, from: Data(json.utf8))
    }

    @Test func readsTheStatusWithoutRegistrationTimeOrHistory() throws {
        let value = try status("""
        {"device":true,"next":{"at":"2026-12-08T03:04:00.000Z","kind":"checkin","test":true},
         "last":{"at":"2026-12-08T03:00:00.000Z","kind":"morning","test":false,"outcome":"no_device","status":null,"reason":null}}
        """)
        #expect(value.device)
        #expect(value.rings == nil)
        #expect(value.serverRegistrationNote(clock: clock) == nil)
        #expect(value.next?.test == true)
        #expect(value.last?.outcome == .noDevice)
        #expect(value.nextNote(clock: clock) == "次 12:04")
        #expect(value.lastNote(clock: clock) == "12:04 このiPhoneが未登録")
    }

    @Test func readsRingHistoryAndShowsTheServerRegistrationTime() throws {
        let value = try status("""
        {"device":true,"deviceRegisteredAt":"2026-12-08T03:04:00.000Z",
         "rings":[
           {"at":"2026-12-08T03:05:00.000Z","kind":"checkin","test":true,"outcome":"sent","status":200,"reason":null},
           {"at":"2026-12-08T03:00:00.000Z","kind":"morning","test":false,"outcome":"no_device","status":null,"reason":null}
         ]}
        """)
        #expect(value.deviceRegisteredAt?.ISO8601Format() == "2026-12-08T03:04:00Z")
        #expect(value.rings?.map(\.outcome) == [.sent, .noDevice])
        #expect(value.serverRegistrationNote(clock: clock) == "サーバーの登録 12:04")
    }

    @Test func showsTheServerEnvironmentNextToTheRegistrationTime() throws {
        let sandbox = try status(#"{"device":true,"deviceRegisteredAt":"2026-12-08T03:04:00.000Z","deviceEnvironment":"sandbox","next":null,"last":null}"#)
        #expect(sandbox.serverRegistrationNote(clock: clock) == "サーバーの登録 12:04（sandbox）")
        let noEnvironment = try status(#"{"device":true,"deviceRegisteredAt":"2026-12-08T03:04:00.000Z","deviceEnvironment":null,"next":null,"last":null}"#)
        #expect(noEnvironment.serverRegistrationNote(clock: clock) == "サーバーの登録 12:04")
    }

    @Test func showsTheNextMorningAndEveningAfterShifting() throws {
        let value = try status("""
        {"device":true,"next":{"at":"2026-12-08T12:30:00.000Z","kind":"evening","test":false},
         "morning":"2026-12-08T23:10:00.000Z","evening":"2026-12-08T12:30:00.000Z","last":null}
        """)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let text = value.anchorNote { ClockTime.text(minutes: ClockTime.minutes($0, calendar: calendar)) }
        #expect(text == "朝 8:10  夜 21:30")
        #expect(value.nextNote() == nil)
        #expect(try status(#"{"device":true,"next":null,"morning":null,"evening":null,"last":null}"#).anchorNote(clock: clock) == nil)
    }

    @Test func aRejectedKeyShowsTheStatusAndReasonFromApple() throws {
        let value = try status("""
        {"device":true,"next":null,
         "last":{"at":"2026-12-08T03:04:00.000Z","kind":"checkin","test":true,"outcome":"failed","status":403,"reason":"InvalidProviderToken"}}
        """)
        #expect(value.nextNote(clock: clock) == nil)
        #expect(value.lastNote(clock: clock) == "12:04 送信失敗（403 InvalidProviderToken）")
    }

    @Test func aFailureBeforeReachingAppleShowsOnlyTheReason() throws {
        let value = try status("""
        {"device":true,"next":null,
         "last":{"at":"2026-12-08T03:04:00.000Z","kind":"checkin","test":true,"outcome":"failed","status":0,"reason":"InvalidSigningKey"}}
        """)
        #expect(value.lastNote(clock: clock) == "12:04 送信失敗（InvalidSigningKey）")
    }

    @Test func nothingIsShownBeforeTheFirstRing() throws {
        let value = try status(#"{"device":false,"deviceRegisteredAt":null,"next":null,"last":null,"rings":[]}"#)
        #expect(value.lastNote(clock: clock) == nil)
        #expect(value.serverRegistrationNote(clock: clock) == nil)
        #expect(value.rings == [])
        #expect(try status(#"{"device":true,"next":null,"last":{"at":"2026-12-08T03:04:00Z","kind":"evening","test":false,"outcome":"sent","status":200,"reason":null}}"#)
            .lastNote(clock: clock) == "12:04 送信済み")
    }

    @Test func theTestRingAsksForOneMinute() async throws {
        let sent = Sent()
        var api = APIClient(baseURL: try #require(URL(string: "https://api.example")), accessToken: { "t" })
        api.transport = { request in
            await sent.set(request)
            let url = try #require(request.url)
            let response = try #require(HTTPURLResponse(url: url, statusCode: 202, httpVersion: nil, headerFields: nil))
            return (Data(#"{"at":"2026-12-08T03:04:00.000Z"}"#.utf8), response)
        }
        try await api.send("POST", "/v1/calls/ring-test", RingTestInput(afterSeconds: 60))
        let request = try #require(await sent.request)
        #expect(request.url?.path == "/v1/calls/ring-test")
        #expect(request.httpBody == Data(#"{"afterSeconds":60}"#.utf8))
    }
}

private actor Sent {
    var request: URLRequest?
    func set(_ request: URLRequest) { self.request = request }
}

private actor VoipDeviceServer {
    private(set) var events: [String] = []
    private(set) var putEnvironments: [String] = []
    private(set) var deviceIDs: [UUID?] = []
    private(set) var deleteBodies: [[String: String]] = []
    let putDuringDelete = XCTestExpectation(description: "PUT before the DELETE response")
    private var deleting = false
    private let deleteStatus: @Sendable () async -> Int

    init(deleteStatus: @escaping @Sendable () async -> Int = { 200 }) {
        self.deleteStatus = deleteStatus
        putDuringDelete.isInverted = true
    }

    func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = try #require(request.url)
        #expect(url.path == "/v1/devices/voip")
        let data = try #require(request.httpBody)
        let body = try JSONDecoder().decode([String: String].self, from: data)
        let token = try #require(body["token"])
        let method = try #require(request.httpMethod)
        events.append("\(method) \(token)")
        if method == "PUT" {
            putEnvironments.append(try #require(body["environment"]))
            deviceIDs.append(body["deviceId"].flatMap(UUID.init(uuidString:)))
        }
        if method == "DELETE" { deleteBodies.append(body) }
        var status = 200
        if method == "DELETE" {
            deleting = true
            status = await deleteStatus()
            deleting = false
            events.append("DELETE \(status)")
        } else if method == "PUT", deleting {
            putDuringDelete.fulfill()
        }
        let response = try #require(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
        return (Data((status == 500 ? #"{"error":"database_error"}"# : "{}").utf8), response)
    }
}

@MainActor
struct AppModelVoipTokenTests {
    private func model(_ server: VoipDeviceServer, config: AppConfig = AppConfig(info: [:])) throws -> AppModel {
        let url = try #require(URL(string: "https://sample.invalid"))
        let api = APIClient(baseURL: url, accessToken: { "sample" }, transport: { try await server.respond(to: $0) })
        return AppModel(store: Store(api: api, database: try LocalDatabase(path: nil)), config: config)
    }

    @Test func theVoipDeviceIDFollowsTheShortCallChoice() async throws {
        let server = VoipDeviceServer()
        let model = try model(server)
        let store = try #require(model.store)
        store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 420, ringForCalls: true, metricSources: MetricSources(),
                                   onboardedAt: Timestamp.format(.now))
        await model.updateVoipToken("aa")?.value
        store.callPrompts.choose(.normal)
        await model.registerDevice()
        store.callPrompts.choose(nil)
        await model.registerDevice()
        #expect(await server.deviceIDs == [nil, store.callPrompts.deviceId, nil])
    }

    @Test(arguments: [false, true], [false, true])
    func coldRegistrationDoesNotEraseAnOptedInDeviceBeforeReadingTheProfile(rings: Bool, offline: Bool) async throws {
        let server = VoipDeviceServer()
        let sampleServer = SampleServer(scene: .firstPlan, demo: rings ? .prompts : nil)
        let sample = try #require(SampleData.store())
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }, transport: { request in
            if request.url?.path == "/v1/devices/voip" { return try await server.respond(to: request) }
            if offline { throw APIClient.Failure.offline }
            return try await sampleServer.respond(to: request)
        })
        let store = Store(api: api, database: sample.database, sources: sample.sources)
        store.callPrompts.choose(.gentle)
        let model = AppModel(store: store, config: AppConfig(info: [:]))
        await model.updateVoipToken("aa")?.value
        let expected: [UUID?] = offline ? [] : [rings ? store.callPrompts.deviceId : nil]
        #expect(await server.deviceIDs == expected)
        await store.load()
        await model.registerDevice()
        #expect(await server.deviceIDs == expected)
    }

    @Test func invalidationDeletesThePreviouslyRegisteredTokenOnlyOnce() async throws {
        let server = VoipDeviceServer()
        let model = try model(server)
        await model.updateVoipToken("aa")?.value
        guard case .registered(token: "aa", at: _) = model.voipRegistration else {
            Issue.record("無効化前のトークンが登録されていない")
            return
        }
        await model.updateVoipToken(nil)?.value
        await model.updateVoipToken(nil)?.value

        #expect(await server.events == ["PUT aa", "DELETE aa", "DELETE 200"])
        #expect(model.voipRegistration == .unregistered)
    }

    @Test(arguments: [("development", "sandbox"), ("production", "production")])
    func registrationSendsTheEnvironmentOfTheBuild(aps: String, expected: String) async throws {
        let server = VoipDeviceServer()
        let model = try model(server, config: AppConfig(info: ["APS_ENVIRONMENT": aps]))
        await model.updateVoipToken("aa")?.value
        await model.updateVoipToken(nil)?.value

        #expect(await server.putEnvironments == [expected])
        #expect(await server.deleteBodies == [["token": "aa"]])
    }

    @Test func failedDeletionShowsTheReasonForUnregistrationFailure() async throws {
        let server = VoipDeviceServer(deleteStatus: { 500 })
        let model = try model(server)
        await model.updateVoipToken("aa")?.value
        await model.updateVoipToken(nil)?.value

        #expect(model.voipRegistration == .unregisterFailed(reason: "サーバー 500 database_error"))
        #expect(model.voipRegistration.note() == "このiPhoneの登録の解除に失敗（サーバー 500 database_error）")
    }

    @Test(.timeLimit(.minutes(1))) func replacementWaitsForTheDeleteResponse() async throws {
        let deleteStarted = AsyncStream<Void>.makeStream()
        let releaseDelete = AsyncStream<Void>.makeStream()
        let server = VoipDeviceServer {
            deleteStarted.continuation.finish()
            for await _ in releaseDelete.stream {}
            return 200
        }
        let model = try model(server)
        await model.updateVoipToken("aa")?.value
        let invalidation = model.updateVoipToken(nil)
        for await _ in deleteStarted.stream {}
        let replacement = model.updateVoipToken("bb")
        let result = await XCTWaiter.fulfillment(of: [server.putDuringDelete], timeout: 0.1)
        #expect(result == .completed)

        releaseDelete.continuation.finish()
        await invalidation?.value
        await replacement?.value
        #expect(await server.events == ["PUT aa", "DELETE aa", "DELETE 200", "PUT bb"])
    }
}
