import Foundation
import Speech

enum CaptureSpeech {
    @MainActor
    static func transcribe(_ file: URL) async -> CaptureTranscript {
        let allowed = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
        }
        guard allowed else { return .failed(.denied) }
        guard !Task.isCancelled else { return .failed(.recognition) }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ja-JP")),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { return .failed(.unsupported) }
        let request = SFSpeechURLRecognitionRequest(url: file)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        recognizer.queue = .main
        let (results, continuation) = AsyncStream<CaptureTranscript>.makeStream()
        let task = recognizer.recognitionTask(with: request) { result, error in
            guard error != nil || result?.isFinal == true else { return }
            continuation.yield(error == nil ? .recognized(result?.bestTranscription.formattedString) : .failed(.recognition))
            continuation.finish()
        }
        defer {
            if Task.isCancelled { task.cancel() }
            withExtendedLifetime((recognizer, task)) {}
        }
        for await transcript in results { return transcript }
        return .failed(.recognition)
    }
}
