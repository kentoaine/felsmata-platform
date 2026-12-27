import Foundation

extension APIClient {
    func registerCapture(_ id: UUID, transcript: String, recordedOn: String? = nil) async throws -> [TaskDTO] {
        struct Input: Encodable {
            let transcript: String
            let captureId: UUID
            let recordedOn: String?
        }
        struct Response: Decodable { let createdTasks: [TaskDTO] }
        let input = Input(transcript: transcript, captureId: id, recordedOn: recordedOn)
        let response: Response = try await send("POST", "/v1/capture/extract", input)
        return response.createdTasks
    }
}
