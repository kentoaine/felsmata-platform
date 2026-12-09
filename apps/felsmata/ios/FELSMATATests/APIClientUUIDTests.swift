import Foundation
import Testing
@testable import FELSMATA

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
        let accepted = [id]
        let api = try client { request in
            #expect(request.url?.path == "/v1/calls/0e5a1234-abcd-4e0f-8000-abcdef123456/apply")
            let body = try #require(request.httpBody)
            let sent = try JSONDecoder().decode([String: [String]].self, from: body)
            #expect(sent == ["acceptedIds": ["0e5a1234-abcd-4e0f-8000-abcdef123456"]])
        }
        let _: [String: Int] = try await api.send("POST", "/v1/calls/\(id.uuidString)/apply", ["acceptedIds": accepted])
    }

    @Test func preservesKeysAndTextContainingUUIDs() async throws {
        let id = "0E5A1234-ABCD-4E0F-8000-ABCDEF123456"
        let body = [id: "ABC", "memo": "メモ \(id) です", "quote": "メモ \"\(id)", "id": id]
        let api = try client { request in
            let data = try #require(request.httpBody)
            let sent = try JSONDecoder().decode([String: String].self, from: data)
            var expected = body
            expected["id"] = id.lowercased()
            #expect(sent == expected)
        }
        try await api.send("POST", "/v1/calls", body)
    }
}
