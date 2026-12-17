import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct WatchCaptureProcessorTests {
    @Test func expirationDuringTranscriptionSkipsRegistration() async {
        let work = Task {
            await WatchCaptureProcessor.process(id: UUID(), transcribe: {
                withUnsafeCurrentTask { $0?.cancel() }
                return .text("メモ")
            }) { _ in
                Issue.record("期限切れの録音を送信した")
                return []
            }
        }
        #expect(await work.value == .apiFailed)
    }

    @Test func failedRecognitionNeverCallsExtraction() async {
        #expect(CaptureTranscript.recognized(" \n ") == .failed(.empty))
        #expect(CaptureTranscript.recognized(nil) == .failed(.empty))
        for reason in [CaptureTranscript.Failure.denied, .unsupported, .empty, .recognition] {
            let outcome = await WatchCaptureProcessor.process(id: UUID(), transcribe: { .failed(reason) }) { _ in
                Issue.record("文字起こしに失敗した録音は送信しない")
                return []
            }
            #expect(outcome == .transcriptionFailed)
        }
    }

    @Test func oneRegistrationReturnsAllCreatedCandidates() async {
        let candidates = (0..<10).map { WatchCandidate(id: UUID(), title: "候補\($0)") }
        var inputs: [String] = []
        let outcome = await WatchCaptureProcessor.process(id: UUID(), transcribe: { .recognized(" 音声メモ ") }) { text in
            inputs.append(text)
            return candidates
        }
        #expect(inputs == ["音声メモ"])
        #expect(outcome == .success(candidates))
    }

    @Test func emptyResponseAndThrownFailureAreDistinct() async {
        let empty = await WatchCaptureProcessor.process(id: UUID(), transcribe: { .text("メモ") }) { _ in [] }
        let failure = await WatchCaptureProcessor.process(id: UUID(), transcribe: { .text("メモ") }) { _ in throw URLError(.timedOut) }
        #expect(empty == .noTasks)
        #expect(failure == .apiFailed)
    }

    @Test func registrationSendsTheRecordingIDAndDecodesTheSavedTask() async throws {
        let captureID = UUID()
        let taskID = UUID()
        let url = try #require(URL(string: "https://example.test"))
        let api = APIClient(baseURL: url, accessToken: { "" }) { request in
            #expect(request.httpMethod == "POST")
            #expect(request.url?.path == "/v1/capture/extract")
            let body = try #require(request.httpBody)
            let input = try JSONDecoder().decode([String: String].self, from: body)
            #expect(input == ["captureId": captureID.uuidString.lowercased(), "transcript": "メモ"])
            let data = Data("""
            {"createdTasks":[{"id":"\(taskID)","title":"作業","goal":"","load":"normal","source":"watch",
              "status":"inbox","created_at":"2026-12-07T09:00:00Z","minutes":40,"fm_task_steps":[
                {"id":"\(UUID())","task_id":"\(taskID)","title":"作業（1/2）","minutes":25,"position":0},
                {"id":"\(UUID())","task_id":"\(taskID)","title":"作業（2/2）","minutes":15,"position":1}]}]}
            """.utf8)
            return (data, try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)))
        }
        let rows = try await api.registerCapture(captureID, transcript: "メモ")
        #expect(rows.map(\.id) == [taskID])
        #expect(rows.first?.fmTaskNodes == nil)
        let candidates = rows.map { WatchCandidate(id: $0.id, title: $0.title) }
        let payload = try JSONEncoder().encode(candidates)
        #expect(!String(decoding: payload, as: UTF8.self).contains("minutes"))
        #expect(rows.first?.status == "inbox")
    }

    @Test func oldServerCandidatesCannotBeReportedAsSaved() async throws {
        let url = try #require(URL(string: "https://example.test"))
        let api = APIClient(baseURL: url, accessToken: { "" }) { _ in
            (Data(#"{"tasks":[]}"#.utf8), try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)))
        }
        await #expect(throws: DecodingError.self) {
            try await api.registerCapture(UUID(), transcript: "メモ")
        }
    }
}
