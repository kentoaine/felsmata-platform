import Foundation
import Speech

enum CaptureSpeech {
    @MainActor
    static func transcribe(_ file: URL) async -> CaptureTranscript {
        let allowed = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
        }
        guard allowed else { return .failed(.denied) }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ja-JP")),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { return .failed(.unsupported) }
        let request = SFSpeechURLRecognitionRequest(url: file)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        recognizer.queue = .main
        var task: SFSpeechRecognitionTask?
        defer { withExtendedLifetime((recognizer, task)) {} }
        return await withCheckedContinuation { continuation in
            var finished = false
            task = recognizer.recognitionTask(with: request) { result, error in
                guard !finished, error != nil || result?.isFinal == true else { return }
                finished = true
                continuation.resume(returning: error == nil ? .recognized(result?.bestTranscription.formattedString) : .failed(.recognition))
            }
        }
    }
}
