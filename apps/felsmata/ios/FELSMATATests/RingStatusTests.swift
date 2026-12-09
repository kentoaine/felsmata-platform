import Foundation
import Testing
@testable import FELSMATA

struct RingStatusTests {
    private let clock: (Date) -> String = { _ in "12:04" }

    private func status(_ json: String) throws -> RingStatus {
        try APIClient.decoder.decode(RingStatus.self, from: Data(json.utf8))
    }

    @Test func readsTheStatusAsTheServerSendsIt() throws {
        let value = try status("""
        {"device":true,"next":{"at":"2026-12-08T03:04:00.000Z","kind":"checkin","test":true},
         "last":{"at":"2026-12-08T03:00:00.000Z","kind":"morning","test":false,"outcome":"no_device","status":null,"reason":null}}
        """)
        #expect(value.device)
        #expect(value.next?.test == true)
        #expect(value.last?.outcome == .noDevice)
        #expect(value.nextNote(clock: clock) == "次 12:04")
        #expect(value.lastNote(clock: clock) == "12:04 このiPhoneが未登録")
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
        let value = try status(#"{"device":false,"next":null,"last":null}"#)
        #expect(value.lastNote(clock: clock) == nil)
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
