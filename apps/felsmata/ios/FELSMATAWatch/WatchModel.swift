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
    enum RecordingError: Equatable {
        case micDenied
        case sessionFailed
        case transferUnavailable

        var symbol: String {
            switch self {
            case .micDenied: "mic.slash"
            case .sessionFailed: "exclamationmark.triangle"
            case .transferUnavailable: "iphone.slash"
            }
        }

        var text: String {
            switch self {
            case .micDenied: "Watch のマイクを許可してください"
            case .sessionFailed: "録音を始められませんでした"
            case .transferUnavailable: "録音を送れませんでした"
            }
        }
    }

    enum RecordPhase: Equatable {
        case idle
        case recording(startedAt: Date, segment: Int)
        case capture(WatchCaptureState)
        case sendingSelection(UUID)
        case selectionSent
        case checkSelectionOnPhone
        case failed(RecordingError)
    }

    static let maxRecordingSeconds: TimeInterval = 15 * 60
    static let maxSegments = 6

    private(set) var nowTask: String?
    private(set) var call = WatchCallState()
    private(set) var talkingSince: Date?
    private(set) var phoneSpeechReady: Bool?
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
    @ObservationIgnored private var interruptionObserver: NSObjectProtocol?
    @ObservationIgnored private var sessionStartedAt: Date?
    @ObservationIgnored private var segmentIndex = 0
    @ObservationIgnored private var userStopped = false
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
        return capture.displayText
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

    private func applyContext(_ context: [String: Any]) {
        if let ready = context[WatchCaptureMetadata.speechReadyKey] as? Bool {
            phoneSpeechReady = ready
        }
    }

    // MARK: - 録音

    func startRecording() async {
        resetRecording()
        guard await AVAudioApplication.requestRecordPermission() else {
            Self.logger.error("watch_record_mic_denied")
            recordPhase = .failed(.micDenied)
            return
        }
        do {
            let audioSession = AVAudioSession.sharedInstance()
            try audioSession.setCategory(.playAndRecord, mode: .default)
            try audioSession.setActive(true)
            sessionStartedAt = .now
            segmentIndex = 1
            userStopped = false
            observeInterruptions()
            try beginSegmentRecorder()
            recordPhase = .recording(startedAt: sessionStartedAt ?? .now, segment: segmentIndex)
            WKInterfaceDevice.current().play(.start)
        } catch {
            let nsError = error as NSError
            Self.logger.error("watch_record_start_failed domain=\(nsError.domain, privacy: .public) code=\(nsError.code, privacy: .public)")
            deactivateAudioSession()
            recordPhase = .failed(.sessionFailed)
        }
    }

    private func beginSegmentRecorder() throws {
        let url = audio.url(for: UUID())
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
        ]
        do {
            let recorder = try AVAudioRecorder(url: url, settings: settings)
            recorder.delegate = self
            guard recorder.record(forDuration: Self.maxRecordingSeconds) else {
                throw CocoaError(.fileWriteUnknown)
            }
            self.recorder = recorder
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
    }

    func stopRecording() {
        userStopped = true
        recorder?.stop()
    }

    private func observeInterruptions() {
        removeInterruptionObserver()
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw),
                  type == .began else { return }
            Task { @MainActor [weak self] in
                guard let self, self.recorder != nil else { return }
                Self.logger.info("watch_record_interrupted")
                self.stopRecording()
            }
        }
    }

    private func removeInterruptionObserver() {
        if let observer = interruptionObserver {
            NotificationCenter.default.removeObserver(observer)
            interruptionObserver = nil
        }
    }

    private func deactivateAudioSession() {
        removeInterruptionObserver()
        recorder = nil
        sessionStartedAt = nil
        segmentIndex = 0
        do {
            try AVAudioSession.sharedInstance().setActive(false)
        } catch {
            Self.logger.error("watch_audio_session_deactivate_failed")
        }
    }

    func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        let finishedAt = Date.now
        self.recorder = nil
        guard flag, let session, session.activationState == .activated, let id = audio.captureID(for: recorder.url) else {
            try? FileManager.default.removeItem(at: recorder.url)
            deactivateAudioSession()
            WKInterfaceDevice.current().play(.stop)
            Self.logger.error("watch_record_finish_failed flag=\(flag, privacy: .public)")
            recordPhase = .failed(flag ? .transferUnavailable : .sessionFailed)
            return
        }

        let metadata = WatchCaptureMetadata(id: id, finishedAt: finishedAt)
        Self.logger.info("recording_finished segment=\(self.segmentIndex, privacy: .public)")
        session.transferFile(recorder.url, metadata: metadata.dictionary)

        if !userStopped && segmentIndex < Self.maxSegments {
            segmentIndex += 1
            do {
                try beginSegmentRecorder()
                recordPhase = .recording(startedAt: sessionStartedAt ?? finishedAt, segment: segmentIndex)
                return
            } catch {
                let nsError = error as NSError
                Self.logger.error("watch_next_segment_failed domain=\(nsError.domain, privacy: .public) code=\(nsError.code, privacy: .public)")
            }
        }

        deactivateAudioSession()
        WKInterfaceDevice.current().play(.stop)
        recordPhase = .capture(WatchCaptureState(metadata: metadata))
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
        let context = session.receivedApplicationContext
        Task { @MainActor in
            applyContext(context)
            isReachable = session.isReachable
            if isReachable { send(.requestState) }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in applyContext(applicationContext) }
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
        DispatchQueue.main.sync { receive(userInfo) }
    }

    nonisolated func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
        guard let error, let metadata = WatchCaptureMetadata(fileTransfer.file.metadata) else { return }
        let nsError = error as NSError
        Self.logger.error("watch_transfer_failed domain=\(nsError.domain, privacy: .public) code=\(nsError.code, privacy: .public)")
        Task { @MainActor in
            guard case .capture(var capture) = recordPhase, capture.metadata.id == metadata.id else { return }
            capture.transferFailed(id: metadata.id)
            recordPhase = .capture(capture)
        }
    }
}
