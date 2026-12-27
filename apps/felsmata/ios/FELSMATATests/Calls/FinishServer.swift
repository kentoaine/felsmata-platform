import Foundation
import Testing
@testable import FELSMATA

actor FinishServer {
    static let reviewQuery = "supportsMemoryChanges=true&supportsMissedCalls=true&supportsEveningShifts=true&supportsDayAnswers=true"
        + "&supportsActionProgress=true&supportsTaskDecisions=true"
    private(set) var finishBodies: [Data] = []
    private(set) var applyBodies: [Data] = []
    private var finishReplies: [(status: Int, body: String)]
    private var applyReplies: [(status: Int, body: String)]
    private let calls: String
    private let pending: String

    init(callID: UUID, finishReplies: [(status: Int, body: String)], applyReplies: [(status: Int, body: String)] = [],
         pending: String = #"{"calls":[]}"#) {
        self.finishReplies = finishReplies
        self.applyReplies = applyReplies
        self.pending = pending
        calls = #"{"calls":[{"id":"\#(callID.uuidString.lowercased())","kind":"manual","started_at":"2026-12-08T00:19:15Z","ended_at":null,"summary":""}]}"#
    }

    func respond(to request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if ["/finish", "/apply", "/calls/pending"].contains(where: { path.hasSuffix($0) }) {
            #expect(request.url?.query == Self.reviewQuery)
        }
        var reply = (status: 200, body: calls)
        if path.hasSuffix("/calls/pending") {
            reply = (status: 200, body: pending)
        } else if path.hasSuffix("/finish") {
            finishBodies.append(request.httpBody ?? Data())
            reply = finishReplies.isEmpty ? (status: 500, body: "{}") : finishReplies.removeFirst()
        } else if path.hasSuffix("/apply") {
            applyBodies.append(request.httpBody ?? Data())
            reply = applyReplies.isEmpty ? (status: 500, body: "{}") : applyReplies.removeFirst()
        }
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil, headerFields: nil) else {
            throw APIClient.Failure.offline
        }
        return (Data(reply.body.utf8), response)
    }
}
