import Foundation
import Testing
@testable import FELSMATA

struct IntroListenTests {
    private let id = UUID()

    private func client(type: String, payload: Data, status: Int = 200, topic: String? = nil) throws -> APIClient {
        let url = try #require(URL(string: "https://api.example"))
        return APIClient(baseURL: url, accessToken: { "sample" }) { request in
            let endpoint = try #require(request.url)
            #expect(request.httpMethod == "POST")
            #expect(endpoint.path == "/v1/mcp/introductions/\(id.uuidString.lowercased())/speech")
            #expect(endpoint.query == "v=2")
            #expect(request.value(forHTTPHeaderField: "Accept") == "audio/mpeg")
            #expect(request.cachePolicy == .reloadIgnoringLocalCacheData)
            let body = try JSONDecoder().decode([String: String].self, from: #require(request.httpBody))
            #expect(body == (topic.map { ["topic": $0] } ?? [:]))
            let response = try #require(HTTPURLResponse(url: endpoint, statusCode: status, httpVersion: nil,
                                                        headerFields: ["Content-Type": type]))
            return (payload, response)
        }
    }

    @Test func topicIsTheOnlyInputForTheVoice() async throws {
        let bytes = Data([1, 2, 3])
        for topic in [nil, "seminar"] {
            let api = try client(type: "audio/mpeg", payload: bytes, topic: topic)
            let result = try await api.introductionSpeech(id, topic: topic)
            #expect(result == bytes)
        }
    }

    @Test func neverPlaysAnErrorAnEmptyFileOrALargeResponse() async throws {
        for (type, bytes) in [("application/json", Data("{}".utf8)), ("audio/mpeg", Data()),
                              ("audio/mpeg", Data(repeating: 0, count: 512_001))] {
            let api = try client(type: type, payload: bytes)
            await #expect(throws: APIClient.Failure.server(status: 200, code: "invalid_audio")) {
                try await api.introductionSpeech(id, topic: nil)
            }
        }
        let revoked = try client(type: "application/json", payload: Data(#"{"error":"speech_disabled"}"#.utf8), status: 403)
        await #expect(throws: APIClient.Failure.server(status: 403, code: "speech_disabled")) {
            try await revoked.introductionSpeech(id, topic: nil)
        }
    }
}
