import AVFAudio
import Foundation
import Speech
import UIKit

enum CapturePermissions {
    static var speechStatus: SFSpeechRecognizerAuthorizationStatus {
        SFSpeechRecognizer.authorizationStatus()
    }

    static var microphoneStatus: AVAudioApplication.recordPermission {
        AVAudioApplication.shared.recordPermission
    }

    static var isOnDeviceJapaneseAvailable: Bool {
        SFSpeechRecognizer(locale: Locale(identifier: "ja-JP"))?.supportsOnDeviceRecognition == true
    }

    static var isSpeechReady: Bool {
        speechStatus == .authorized && isOnDeviceJapaneseAvailable
    }

    static var summary: String {
        switch speechStatus {
        case .authorized:
            isOnDeviceJapaneseAvailable ? "許可済み" : "端末内非対応"
        case .notDetermined:
            "未設定"
        case .denied, .restricted:
            "許可が必要"
        @unknown default:
            "未設定"
        }
    }

    static func label(for status: SFSpeechRecognizerAuthorizationStatus) -> String {
        switch status {
        case .authorized: "許可済み"
        case .notDetermined: "未設定"
        case .denied: "拒否"
        case .restricted: "制限中"
        @unknown default: "未設定"
        }
    }

    static func label(for status: AVAudioApplication.recordPermission) -> String {
        switch status {
        case .granted: "許可済み"
        case .undetermined: "未設定"
        case .denied: "拒否"
        @unknown default: "未設定"
        }
    }

    @MainActor
    static func requestSpeechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { status in
                continuation.resume(returning: status)
            }
        }
    }

    @MainActor
    static func requestMicrophonePermission() async -> Bool {
        await AVAudioApplication.requestRecordPermission()
    }
}

enum CaptureSpeech {
    @MainActor
    static func transcribe(_ file: URL, canPrompt: Bool? = nil) async -> CaptureTranscript {
        let shouldPrompt = canPrompt ?? (UIApplication.shared.applicationState == .active)
        let status: SFSpeechRecognizerAuthorizationStatus
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            status = .authorized
        case .denied, .restricted:
            return .failed(.denied)
        case .notDetermined:
            guard shouldPrompt else { return .failed(.notDetermined) }
            status = await CapturePermissions.requestSpeechAuthorization()
        @unknown default:
            return .failed(.denied)
        }

        switch status {
        case .authorized: break
        case .notDetermined: return .failed(.notDetermined)
        case .denied, .restricted: return .failed(.denied)
        @unknown default: return .failed(.denied)
        }

        guard !Task.isCancelled else { return .failed(.recognition(domain: "cancelled", code: 0)) }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ja-JP")),
              recognizer.supportsOnDeviceRecognition else {
            return .failed(.onDeviceUnavailable)
        }
        guard recognizer.isAvailable else {
            return .failed(.unavailable)
        }

        let request = SFSpeechURLRecognitionRequest(url: file)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        recognizer.queue = .main
        let (results, continuation) = AsyncStream<CaptureTranscript>.makeStream()
        let task = recognizer.recognitionTask(with: request) { result, error in
            guard error != nil || result?.isFinal == true else { return }
            if let error {
                let nsError = error as NSError
                continuation.yield(.failed(.recognition(domain: nsError.domain, code: nsError.code)))
            } else {
                continuation.yield(.recognized(result?.bestTranscription.formattedString))
            }
            continuation.finish()
        }
        defer {
            if Task.isCancelled { task.cancel() }
            withExtendedLifetime((recognizer, task)) {}
        }
        for await transcript in results { return transcript }
        return .failed(.recognition(domain: "stream_closed", code: 0))
    }
}
