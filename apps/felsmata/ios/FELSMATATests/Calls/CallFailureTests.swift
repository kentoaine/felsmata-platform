import CallKit
import ElevenLabs
import Foundation
import Testing
@testable import FELSMATA

struct CallFailureTests {
    @Test func microphoneDenialHasItsOwnMessage() {
        let failure = CallFailure.classify(CallFailure.micDenied, at: .microphone)
        #expect(failure.diagnosticCode == "mic_denied")
        #expect(failure.userMessage == "設定でマイクを許可してください")
        #expect(failure.httpStatus == nil)
        #expect(CallFailure.classify(APIClient.Failure.notConfigured, at: .api) == .unknown)
    }

    @Test func callKitDistinguishesTransactionAndAudioErrorNumbers() {
        let rejected = NSError(domain: CXErrorDomainRequestTransaction, code: 2)
        let failure = CallFailure.classify(rejected, at: .callKit)
        #expect(failure.kindCode == "callkit")
        #expect(failure.diagnosticCode == "callkit 2")
        #expect(failure.userMessage == nil)
        let audioFailure = NSError(domain: NSOSStatusErrorDomain, code: -50)
        let audio = CallFailure.classify(audioFailure, at: .callKit)
        #expect(audio.diagnosticCode == "callkit_audio -50")
        #expect(audio.userMessage == nil)
        let other = NSError(domain: NSCocoaErrorDomain, code: 2)
        #expect(CallFailure.classify(other, at: .callKit).diagnosticCode == "callkit")
    }

    @Test func signedOutIsDistinctFromUpstreamAuthentication() {
        let localFailure = CallFailure.classify(APIClient.Failure.signedOut(response: nil), at: .api)
        #expect(localFailure.diagnosticCode == "signed_out")
        #expect(localFailure.httpStatus == nil)
        #expect(localFailure.serverCode == nil)
        #expect(localFailure.userMessage == nil)
        for (status, code) in [(403, "forbidden"), (502, "database_unauthorized"), (502, "voice_service_error")] {
            let error = APIClient.Failure.server(status: status, code: code)
            let failure = CallFailure.classify(error, at: .api)
            #expect(failure.diagnosticCode == "api_\(status) \(code)")
            #expect(failure.httpStatus == status)
            #expect(failure.serverCode == code)
            #expect(failure.userMessage == nil)
        }
    }

    @Test func httpUnauthorizedRetainsOnlyRecognizedCodes() async throws {
        let url = try #require(URL(string: "https://example.invalid"))
        let response = try #require(HTTPURLResponse(url: url, statusCode: 401, httpVersion: nil, headerFields: nil))
        for responseCode in ["missing_token", "invalid_token", "unexpected response detail", ""] {
            let data = try JSONEncoder().encode(["error": responseCode])
            let api = APIClient(baseURL: url, accessToken: { "" }, transport: { _ in (data, response) })
            do {
                try await api.send("POST", "/v1/calls", [String: String]())
                Issue.record("HTTP 401 を受信したら発信を中断する")
            } catch {
                let failure = CallFailure.classify(error, at: .api)
                #expect(failure.diagnosticCode == "signed_out")
                #expect(failure.httpStatus == 401)
                let expected = ["missing_token", "invalid_token"].contains(responseCode) ? responseCode : nil
                #expect(failure.serverCode == expected)
            }
        }
    }

    @Test func unknownResponseTextDoesNotReachTheDiagnostic() {
        for text in ["", "unlisted", "unexpected response detail"] {
            let error = APIClient.Failure.server(status: 503, code: text)
            let failure = CallFailure.classify(error, at: .api)
            #expect(failure.diagnosticCode == "api_503")
            #expect(failure.serverCode == nil)
        }
    }

    @Test func offlineAndUnknownHaveDistinctMessages() {
        for error: Error in [APIClient.Failure.offline, URLError(.notConnectedToInternet)] {
            let offline = CallFailure.classify(error, at: .api)
            #expect(offline.diagnosticCode == "offline")
            #expect(offline.userMessage == "通信できませんでした")
        }
        let unknown = CallFailure.classify(CocoaError(.coderReadCorrupt), at: .api)
        #expect(unknown.diagnosticCode == "unknown")
        #expect(unknown.userMessage == nil)
    }

    @Test func onlyAgentReadinessTimeoutIsAVoiceTimeout() {
        let timeout = CallFailure.classify(ConversationError.agentTimeout, at: .voice)
        #expect(timeout.diagnosticCode == "voice_timeout")
        #expect(timeout.userMessage == nil)
        let failure = CallFailure.classify(ConversationError.connectionFailed("connection detail"), at: .voice)
        #expect(failure.diagnosticCode == "voice_connect")
        #expect(failure.userMessage == nil)
        #expect(CallFailure.classify(URLError(.timedOut), at: .voice) == .voiceConnect)
    }
}

struct AppConfigTests {
    struct Scenario {
        var supabaseURL: String? = "https://auth.example.invalid"
        var anonKey: String? = "test-anon-key"
        var apiURL: String? = "https://api.example.invalid"
        var googleID: String? = "test-client"
        var googleServerID: String? = "test-server-client"
        let apple: Bool
        let google: Bool
        var message: String? = nil
    }

    @Test(arguments: [
        Scenario(apple: true, google: true),
        Scenario(googleServerID: nil, apple: true, google: true),
        Scenario(googleID: nil, apple: true, google: false, message: "Googleの接続先が未設定です"),
        Scenario(supabaseURL: nil, apple: false, google: false, message: "Supabaseが未設定です"),
        Scenario(anonKey: nil, apple: false, google: false, message: "Supabaseが未設定です"),
        Scenario(apiURL: nil, apple: false, google: false, message: "APIが未設定です"),
        Scenario(supabaseURL: nil, anonKey: nil, apiURL: nil, googleID: nil, googleServerID: nil,
                 apple: false, google: false, message: "接続先が未設定です"),
        Scenario(googleID: "REPLACE_ME", apple: true, google: false, message: "Googleの接続先が未設定です"),
        Scenario(anonKey: "$(SUPABASE_ANON_KEY)", apple: false, google: false, message: "Supabaseが未設定です"),
        Scenario(apiURL: "https://REPLACE.example.invalid", apple: false, google: false, message: "APIが未設定です"),
        Scenario(googleID: "  ", apple: true, google: false, message: "Googleの接続先が未設定です"),
    ])
    func signInAvailability(_ scenario: Scenario) {
        let info: [String: String?] = [
            "SUPABASE_URL": scenario.supabaseURL,
            "SUPABASE_ANON_KEY": scenario.anonKey,
            "FELSMATA_API_URL": scenario.apiURL,
            "GIDClientID": scenario.googleID,
            "GIDServerClientID": scenario.googleServerID,
        ]
        let config = AppConfig(info: info.compactMapValues { $0 })

        #expect(config.canSignInWithApple == scenario.apple)
        #expect(config.canSignInWithGoogle == scenario.google)
        #expect(config.signInConfigurationMessage == scenario.message)
    }

    @Test(arguments: [
        ("development", PushEnvironment.sandbox),
        ("production", .production),
        ("", .production),
        ("$(APS_ENVIRONMENT)", .production),
        ("staging", .production),
    ])
    func pushEnvironmentFollowsTheApsEntitlement(value: String, expected: PushEnvironment) {
        #expect(AppConfig(info: ["APS_ENVIRONMENT": value]).pushEnvironment == expected)
    }

    @Test func pushEnvironmentIsProductionWhenUnset() {
        #expect(AppConfig(info: [:]).pushEnvironment == .production)
    }
}

extension CallFailureTests {
    @MainActor
    @Test func hangUpSendsFinishAfterTranscriptSaveFails() async throws {
        let url = try #require(URL(string: "https://sample.invalid"))
        try await confirmation("通話のまとめを1回送る") { finishSent in
            let api = APIClient(baseURL: url, accessToken: { "" }, transport: { request in
                let url = try #require(request.url)
                let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
                guard url.lastPathComponent == "finish" else { return (Data(#"{"calls":[]}"#.utf8), response) }
                #expect(request.httpMethod == "POST")
                finishSent()
                let id = url.deletingLastPathComponent().lastPathComponent
                let finished = #"{"call":{"id":"\#(id)","kind":"manual","started_at":"2026-12-08T00:19:15Z","ended_at":"2026-12-08T00:22:30Z","summary":""},"items":[],"transcript":""}"#
                return (Data(finished.utf8), response)
            })
            let store = Store(api: api, database: try LocalDatabase(path: nil),
                              sources: DeviceSources(healthMetrics: { _ in [] }, events: { _, _ in [] }, currentPlace: { nil }))
            let session = CallSession.sample("short", store: store)
            try await store.database.queue.write { try $0.drop(table: "transcript") }

            await session.hangUp()

            #expect(session.phase == .review)
            #expect(session.finishFailure == nil)
        }
    }
}

/// #21 の前は apply が [UUID] をそのまま送り、大文字の ID が DB の小文字の id と一致せず全件却下された。
struct APIClientUUIDTests {
    private func client(checkRequest: @escaping @Sendable (URLRequest) throws -> Void) throws -> APIClient {
        let url = try #require(URL(string: "https://sample.invalid"))
        let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
        return APIClient(baseURL: url, accessToken: { "" }, transport: { request in
            try checkRequest(request)
            return (Data("{}".utf8), response)
        })
    }

    @Test func applySendsLowercaseUUIDsInThePathAndAcceptedIds() async throws {
        let id = try #require(UUID(uuidString: "0E5A1234-ABCD-4E0F-8000-ABCDEF123456"))
        let secondID = try #require(UUID(uuidString: "AE3412BC-EDCB-4A12-9F00-FEDCBA654321"))
        let accepted = [id, secondID]
        let api = try client { request in
            #expect(request.url?.path == "/v1/calls/0e5a1234-abcd-4e0f-8000-abcdef123456/apply")
            let body = try #require(request.httpBody)
            let sent = try JSONDecoder().decode([String: [String]].self, from: body)
            #expect(sent == ["acceptedIds": ["0e5a1234-abcd-4e0f-8000-abcdef123456", "ae3412bc-edcb-4a12-9f00-fedcba654321"]])
        }
        let _: [String: Int] = try await api.send("POST", "/v1/calls/\(id.uuidString)/apply", ["acceptedIds": accepted])
    }

    @Test func preservesKeysAndTextContainingUUIDs() async throws {
        let id = "0E5A1234-ABCD-4E0F-8000-ABCDEF123456"
        let body = [
            id: "ABC", "memo": "メモ \(id) です", "quote": "メモ \"\(id)", "id": id,
            "fieldText": "メモ a:\"\(id)\" です", "arrayText": "メモ [\"\(id)\"] です"
        ]
        let api = try client { request in
            let data = try #require(request.httpBody)
            let sent = try JSONDecoder().decode([String: String].self, from: data)
            var expected = body
            expected["id"] = id.lowercased()
            #expect(sent == expected)
        }
        try await api.send("POST", "/v1/calls", body)
    }

    @Test func sendsLowercaseUUIDsInPathQueryAndNestedObject() async throws {
        let id = try #require(UUID(uuidString: "0E5A1234-ABCD-4E0F-8000-ABCDEF123456"))
        let lowercaseID = id.uuidString.lowercased()
        let api = try client { request in
            #expect(request.url?.path == "/v1/x/\(lowercaseID)")
            #expect(request.url?.query == "after=\(lowercaseID)")
            let body = try #require(request.httpBody)
            let sent = try JSONDecoder().decode([String: [String: String]].self, from: body)
            #expect(sent == ["task": ["categoryId": lowercaseID]])
        }
        try await api.send("POST", "/v1/x/\(id.uuidString)?after=\(id.uuidString)", ["task": ["categoryId": id]])
    }
}
