import Foundation
import Testing
@testable import FELSMATA

struct RingStatusTests {
    private let clock: (Date) -> String = { _ in "12:04" }

    @Test func registrationNeedsBothATokenAndAStore() {
        let state = VoipRegistration.unregistered
        #expect(!state.shouldSend(token: nil, hasStore: true, serverDevice: false))
        #expect(!state.shouldSend(token: "", hasStore: true, serverDevice: false))
        #expect(!state.shouldSend(token: "aa", hasStore: false, serverDevice: false))
    }

    @Test func firstRegistrationAndFailedRegistrationAreSent() {
        #expect(VoipRegistration.unregistered.shouldSend(token: "aa", hasStore: true))
        #expect(VoipRegistration.failed(reason: "通信できない").shouldSend(token: "aa", hasStore: true))
    }

    @Test func registrationRenewsWhenTheTokenChangesOrTheServerLostIt() {
        let now = Date.now
        let state = VoipRegistration.registered(token: "aa", at: now)
        #expect(state.shouldSend(token: "bb", hasStore: true, serverDevice: true, now: now))
        #expect(state.shouldSend(token: "aa", hasStore: true, serverDevice: false, now: now))
        #expect(!state.shouldSend(token: "aa", hasStore: true, serverDevice: true, now: now))
    }

    @Test func registrationRenewsAtTwelveHoursSinceSuccess() {
        let registeredAt = Date(timeIntervalSince1970: 0)
        let state = VoipRegistration.registered(token: "aa", at: registeredAt)
        let renewal = registeredAt.addingTimeInterval(12 * 3600)
        #expect(!state.shouldSend(token: "aa", hasStore: true, now: renewal.addingTimeInterval(-1)))
        #expect(state.shouldSend(token: "aa", hasStore: true, now: renewal))
        #expect(state.shouldSend(token: "aa", hasStore: true, now: renewal.addingTimeInterval(1)))
    }

    @Test func registrationShowsTheTimeOfSuccessOrTheReasonForFailure() {
        #expect(VoipRegistration.unregistered.note() == "このiPhoneは未登録")
        let registered = VoipRegistration.registered(token: "aa", at: .now)
        #expect(registered.note(clock: clock) == "このiPhoneの登録 12:04 済み")
        let failed = VoipRegistration.failed(reason: "通信できない")
        #expect(failed.note() == "このiPhoneの登録に失敗（通信できない）")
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

    @Test func showsTheNextMorningAndEveningAfterShifting() throws {
        let value = try status("""
        {"device":true,"next":null,"morning":"2026-12-08T23:10:00.000Z","evening":"2026-12-08T13:00:00.000Z","last":null}
        """)
        #expect(value.anchorNote(clock: clock) == "朝 12:04  夜 12:04")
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
