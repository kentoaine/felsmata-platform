import AVFAudio
import Foundation
import Observation
import OSLog
import WatchConnectivity
import WatchKit

/// Watch の状態。通話は iPhone で動き、Watch はその様子を映して操作を送る。録音は Watch で録って iPhone に渡す。
@MainActor
@Observable
final class WatchModel: NSObject, WCSessionDelegate, @preconcurrency AVAudioRecorderDelegate {
    enum RecordPhase: Equatable {
        case idle, recording(startedAt: Date), capture(WatchCaptureState), sendingSelection(UUID), selectionSent, checkSelectionOnPhone, failed
    }

    static let maxRecordingSeconds: TimeInterval = 15 * 60

    private(set) var nowTask: String?
    private(set) var call = WatchCallState()
    private(set) var talkingSince: Date?
    private(set) var recordPhase: RecordPhase = .idle {
        didSet {
            if case .capture(let capture) = recordPhase {
                UserDefaults.standard.set(try? JSONEncoder().encode(capture), forKey: Self.captureKey)
            } else {
                UserDefaults.standard.removeObject(forKey: Self.captureKey)
            }
        }
    }
    private(set) var isReachable = false
    var kept: Set<UUID> = []

    private static let captureKey = "watch.latestCapture"
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app.watchkitapp", category: "capture")
    private let audio = WatchCaptureAudio(directory: FileManager.default.temporaryDirectory)
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    override init() {
        super.init()
        audio.removeExpired(at: .now)
        if let data = UserDefaults.standard.data(forKey: Self.captureKey),
           var capture = try? JSONDecoder().decode(WatchCaptureState.self, from: data) {
            capture.checkTimeout(at: .now)
            if case .result(let outcome) = capture.phase {
                audio.removeIfTerminal(capture.metadata.id, outcome: outcome)
            }
            recordPhase = .capture(capture)
            kept = Set(candidates.map(\.id))
        }
        session?.delegate = self
        session?.activate()
        scheduleTimeout()
    }

    var candidates: [WatchCandidate] {
        guard case .capture(let capture) = recordPhase, case .result(.success(let list)) = capture.phase else { return [] }
        return list
    }

    var captureLabel: String? {
        guard case .capture(let capture) = recordPhase else { return nil }
        switch capture.phase {
        case .extracting: return "タスクを探しています"
        case .checkOnPhone: return "iPhone で確認"
        case .transferFailed: return "録音を送れませんでした"
        case .result(let outcome): return outcome.text
        }
    }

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
        case .captureResult(let reply):
            guard reply.attempt > 0 else { return }
            audio.removeIfTerminal(reply.id, outcome: reply.outcome)
            guard case .capture(var capture) = recordPhase, capture.receive(reply) else { return }
            timeout?.cancel()
            recordPhase = .capture(capture)
            kept = Set(candidates.map(\.id))
        default: break
        }
    }

    // MARK: - 録音

    func startRecording() async {
        resetRecording()
        guard await AVAudioApplication.requestRecordPermission() else {
            recordPhase = .failed
            return
        }
        let url = audio.url(for: UUID())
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
            try? FileManager.default.removeItem(at: url)
            try? AVAudioSession.sharedInstance().setActive(false)
            recordPhase = .failed
        }
    }

    func stopRecording() {
        recorder?.stop()
    }

    func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        let finishedAt = Date.now
        self.recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false)
        WKInterfaceDevice.current().play(.stop)
        guard flag, let session, session.activationState == .activated, let id = audio.captureID(for: recorder.url) else {
            try? FileManager.default.removeItem(at: recorder.url)
            recordPhase = .failed
            return
        }
        let metadata = WatchCaptureMetadata(id: id, finishedAt: finishedAt)
        recordPhase = .capture(WatchCaptureState(metadata: metadata))
        Self.logger.info("recording_finished")
        session.transferFile(recorder.url, metadata: metadata.dictionary)
        scheduleTimeout()
    }

    func checkTimeout() {
        guard case .capture(var capture) = recordPhase, capture.phase == .extracting else { return }
        capture.checkTimeout(at: .now)
        if capture.phase == .checkOnPhone { recordPhase = .capture(capture) }
    }

    private func scheduleTimeout() {
        timeout?.cancel()
        guard case .capture(let capture) = recordPhase, capture.phase == .extracting else { return }
        let delay = max(0, capture.deadline.timeIntervalSinceNow)
        timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            self?.checkTimeout()
        }
    }

    func confirmCandidates(keeping selection: Set<UUID>) {
        guard case .capture(let capture) = recordPhase else { return }
        let dropped = candidates.map(\.id).filter { !selection.contains($0) }
        guard !dropped.isEmpty else { return }
        guard let session, session.isReachable else {
            recordPhase = .checkSelectionOnPhone
            return
        }
        let message = WatchMessage.keepCandidates(kept: Array(selection), dropped: dropped)
        recordPhase = .sendingSelection(capture.metadata.id)
        session.sendMessage(message.dictionary, replyHandler: { [weak self] _ in
            Task { @MainActor in
                guard let self, self.recordPhase == .sendingSelection(capture.metadata.id) else { return }
                self.recordPhase = .selectionSent
            }
        }, errorHandler: { [weak self] _ in
            Task { @MainActor in
                guard let self, self.recordPhase == .sendingSelection(capture.metadata.id) else { return }
                self.recordPhase = .checkSelectionOnPhone
            }
        })
    }

    func resetRecording() {
        timeout?.cancel()
        kept = []
        recordPhase = .idle
    }

    // MARK: - WCSessionDelegate

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        Task { @MainActor in
            isReachable = session.isReachable
            if isReachable { send(.requestState) }
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in
            isReachable = session.isReachable
            if isReachable { send(.requestState) }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        Task { @MainActor in receive(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        // WCSession の直列バックグラウンドキューに戻る前に、返信を Watch に保存する。
        DispatchQueue.main.sync { receive(userInfo) }
    }

    nonisolated func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
        guard error != nil, let metadata = WatchCaptureMetadata(fileTransfer.file.metadata) else { return }
        Task { @MainActor in
            guard case .capture(var capture) = recordPhase, capture.metadata.id == metadata.id else { return }
            capture.transferFailed(id: metadata.id)
            recordPhase = .capture(capture)
        }
    }
}
