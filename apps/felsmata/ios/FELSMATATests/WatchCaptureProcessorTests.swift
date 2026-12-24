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
        let failures: [(CaptureTranscript.Failure, CaptureFailureDetail)] = [
            (.notDetermined, .speechNotDetermined),
            (.denied, .speechDenied),
            (.onDeviceUnavailable, .speechOnDeviceUnavailable),
            (.unavailable, .speechUnavailable),
            (.empty, .speechEmpty),
            (.recognition(domain: "kAFAssistantErrorDomain", code: 203), .speechFailed),
        ]
        for (reason, expectedDetail) in failures {
            let result = await WatchCaptureProcessor.processDetailed(id: UUID(), transcribe: { .failed(reason) }) { _, _ in
                Issue.record("文字起こしに失敗した録音は送信しない")
                return []
            }
            #expect(result.outcome == .transcriptionFailed)
            #expect(result.detail == expectedDetail)
            #expect(!result.deferred)
        }
    }

    @Test func savedTranscriptSkipsSpeechAndChunksLongTextDeterministically() async {
        let baseID = UUID()
        let firstSentence = String(repeating: "あ", count: 15_000) + "。"
        let secondSentence = String(repeating: "い", count: 10_000) + "。"
        let longText = firstSentence + secondSentence
        let sharedID = UUID()
        let secondID = UUID()
        var sent: [(UUID, Int)] = []

        let result = await WatchCaptureProcessor.processDetailed(
            id: baseID,
            savedTranscript: longText,
            transcribe: {
                Issue.record("保存済みの文字起こしがあるのに再認識した")
                return .failed(.empty)
            },
            registerChunk: { chunkID, text in
                sent.append((chunkID, text.count))
                return sent.count == 1
                    ? [WatchCandidate(id: sharedID, title: "課題1")]
                    : [WatchCandidate(id: sharedID, title: "課題1"), WatchCandidate(id: secondID, title: "課題2")]
            }
        )

        #expect(sent.count == 2)
        #expect(sent[0].0 == baseID)
        #expect(sent[1].0 == CaptureChunking.chunkID(base: baseID, index: 1))
        #expect(sent[0].1 <= CaptureChunking.maxCharacters)
        #expect(sent[1].1 <= CaptureChunking.maxCharacters)
        #expect(result.outcome == .success([
            WatchCandidate(id: sharedID, title: "課題1"),
            WatchCandidate(id: secondID, title: "課題2"),
        ]))
        #expect(result.detail == nil)
        #expect(!result.deferred)
    }

    @Test(arguments: [0, 1])
    func localRecognitionDoesNotSendBeforeConsentOrAfterWithdrawal(allowedChunks: Int) async {
        var attempts = 0
        var saved: String?
        let memo = String(repeating: "あ", count: CaptureChunking.maxCharacters + 20)
        let result = await WatchCaptureProcessor.processDetailed(
            id: UUID(),
            onTranscribed: { saved = $0 },
            mayRegister: { attempts < allowedChunks },
            transcribe: { .text(memo) },
            registerChunk: { _, _ in
                attempts += 1
                return []
            }
        )
        #expect(attempts == allowedChunks)
        #expect(saved == memo && result.transcript == memo && result.deferred)
    }

    @Test func cancellationDuringExtractionDefersWithTranscriptPreserved() async {
        var saved = ""
        let work = Task {
            await WatchCaptureProcessor.processDetailed(
                id: UUID(),
                onTranscribed: { saved = $0 },
                transcribe: { .text("講義のメモ") },
                registerChunk: { _, _ in
                    withUnsafeCurrentTask { $0?.cancel() }
                    throw CancellationError()
                }
            )
        }
        let result = await work.value
        #expect(saved == "講義のメモ")
        #expect(result.deferred)
        #expect(result.transcript == "講義のメモ")
    }

    @Test func apiErrorsMapToDistinctFailureDetails() async {
        let cases: [(Error, CaptureFailureDetail)] = [
            (APIClient.Failure.offline, .networkOffline),
            (APIClient.Failure.signedOut(response: .invalidToken), .authRequired),
            (APIClient.Failure.server(status: 400, code: "invalid_input"), .apiClientError),
            (APIClient.Failure.server(status: 502, code: "model_error"), .apiServerError),
            (DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "bad")), .apiDecodingError),
        ]
        for (error, expected) in cases {
            let result = await WatchCaptureProcessor.processDetailed(id: UUID(), transcribe: { .text("メモ") }) { _, _ in
                throw error
            }
            #expect(result.outcome == .apiFailed)
            #expect(result.detail == expected)
            #expect(result.transcript == "メモ")
            #expect(!result.deferred)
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
