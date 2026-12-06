import AVFAudio
import Foundation
import Observation
import WatchConnectivity
import WatchKit

/// Watch の状態。通話は iPhone で動き、Watch はその様子を映して操作を送る。録音は Watch で録って iPhone に渡す。
@MainActor
@Observable
final class WatchModel: NSObject, @preconcurrency WCSessionDelegate, @preconcurrency AVAudioRecorderDelegate {
    enum RecordPhase: Equatable {
        case idle, recording(startedAt: Date), extracting, review, sent(Int), failed
    }

    static let maxRecordingSeconds: TimeInterval = 15 * 60

    private(set) var nowTask: String?
    private(set) var call = WatchCallState()
    private(set) var talkingSince: Date?
    private(set) var recordPhase: RecordPhase = .idle
    var candidates: [WatchCandidate] = []
    var kept: Set<UUID> = []

    @ObservationIgnored private var recorder: AVAudioRecorder?
    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    func start() {
        session?.delegate = self
        session?.activate()
    }

    var isReachable: Bool { session?.isReachable == true }

    func send(_ message: WatchMessage) {
        guard let session, session.activationState == .activated else { return }
        session.sendMessage(message.dictionary, replyHandler: { [weak self] reply in
            Task { @MainActor in self?.receive(reply) }
        }, errorHandler: { [weak self] _ in
            Task { @MainActor in
                if message == .startCall { self?.call.phase = .failed }
            }
        })
    }

    private func receive(_ dictionary: [String: Any]) {
        switch WatchMessage(dictionary) {
        case .state(let task, let state):
            nowTask = task
            if state.phase == .talking, call.phase != .talking { talkingSince = .now }
            call = state
        case .candidates(let list):
            guard recordPhase == .extracting else { return }
            candidates = list
            kept = Set(list.map(\.id))
            recordPhase = list.isEmpty ? .sent(0) : .review
        default: break
        }
    }

    // MARK: - 録音

    func startRecording() async {
        guard await AVAudioApplication.requestRecordPermission() else {
            recordPhase = .failed
            return
        }
        let url = FileManager.default.temporaryDirectory.appending(path: "capture-\(UUID().uuidString).m4a")
        let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
                                       AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue]
        do {
            try AVAudioSession.sharedInstance().setCategory(.record, mode: .default)
            try AVAudioSession.sharedInstance().setActive(true)
            let recorder = try AVAudioRecorder(url: url, settings: settings)
            recorder.delegate = self
            guard recorder.record(forDuration: Self.maxRecordingSeconds) else { throw CocoaError(.fileWriteUnknown) }
            self.recorder = recorder
            recordPhase = .recording(startedAt: .now)
            WKInterfaceDevice.current().play(.start)
        } catch {
            try? AVAudioSession.sharedInstance().setActive(false)
            recordPhase = .failed
        }
    }

    func stopRecording() {
        recorder?.stop()
    }

    func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        self.recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false)
        WKInterfaceDevice.current().play(.stop)
        guard flag, let session, session.activationState == .activated else {
            try? FileManager.default.removeItem(at: recorder.url)
            recordPhase = .failed
            return
        }
        session.transferFile(recorder.url, metadata: [WatchMessage.captureKey: true])
        recordPhase = .extracting
    }

    func confirmCandidates() {
        let dropped = candidates.map(\.id).filter { !kept.contains($0) }
        send(.keepCandidates(kept: Array(kept), dropped: dropped))
        recordPhase = .sent(kept.count)
    }

    func dropAllCandidates() {
        send(.keepCandidates(kept: [], dropped: candidates.map(\.id)))
        resetRecording()
    }

    func resetRecording() {
        candidates = []
        kept = []
        recordPhase = .idle
    }

    // MARK: - WCSessionDelegate

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        send(.requestState)
    }

    func sessionReachabilityDidChange(_ session: WCSession) {
        send(.requestState)
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        receive(message)
    }

    func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
        if error != nil, recordPhase == .extracting { recordPhase = .failed }
    }
}
