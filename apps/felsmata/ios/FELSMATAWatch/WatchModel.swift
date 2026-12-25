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
        case phoneRequired
        case expired
    }

    enum RecordPhase: Equatable {
        case idle
        case recording(start: WatchCaptureStart, segment: Int)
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
    private(set) var captureGeneration: UUID?
    private(set) var recordPhase: RecordPhase = .idle {
        didSet {
            if case .capture(let capture) = recordPhase {
                UserDefaults.standard.set(try? JSONEncoder().encode(capture.forStorage), forKey: Self.captureKey)
            } else {
                UserDefaults.standard.removeObject(forKey: Self.captureKey)
            }
        }
    }
    private(set) var isReachable = false
    var kept: Set<UUID> = []

    private static let captureKey = "watch.latestCapture"
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app.watchkitapp", category: "capture")
    let audio = WatchCaptureAudio(directory: URL.applicationSupportDirectory.appending(path: "WatchCaptures"))
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    @ObservationIgnored private var interruptionObserver: NSObjectProtocol?
    @ObservationIgnored private var userStopped = false
    var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    override init() {
        super.init()
        WatchCaptureAudio(directory: FileManager.default.temporaryDirectory).removeExpired(at: .now)
        audio.removeExpired(at: .now)
        session?.delegate = self
        session?.activate()
    }

    var candidates: [WatchCandidate] {
        guard case .capture(let capture) = recordPhase, capture.metadata.start.generation == captureGeneration,
              capture.metadata.canTransfer(at: .now), case .result(.success(let list)) = capture.phase else { return [] }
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

    func receive(_ dictionary: [String: Any]) {
        guard let message = WatchMessage(dictionary) else { return }
        switch message {
        case .state(let task, let state):
            nowTask = task
            if state.phase == .talking, call.phase != .talking { talkingSince = .now }
            call = state
        case .sendCapture(let reference):
            transferRecording(reference)
        case .captureReceived(let reference), .captureUpdated(let reference), .reviewCapture(let reference):
            guard reference.generation == captureGeneration else { return }
            audio.acknowledge(reference)
            guard case .capture(var capture) = recordPhase, capture.metadata.reference == reference else { return }
            if case .captureUpdated = message {
                if isReachable { send(.captureSync(reference)) }
                return
            }
            guard case .reviewCapture = message, capture.requestReview(reference) else { return }
            timeout?.cancel()
            recordPhase = .capture(capture)
        case .captureResult(let reply):
            if case .success = reply.outcome, !isReachable { return }
            guard let captureGeneration, reply.generation == captureGeneration,
                  case .capture(var capture) = recordPhase, capture.metadata.canTransfer(at: .now), capture.receive(reply) else { return }
            audio.removeIfTerminal(capture.metadata.reference, outcome: reply.outcome)
            timeout?.cancel()
            recordPhase = .capture(capture)
            kept = Set(candidates.map(\.id))
        default: break
        }
    }

    private func applyContext(_ dictionary: [String: Any]) {
        let context = WatchCaptureContext(dictionary)
        phoneSpeechReady = context.speechReady
        if captureGeneration != context.generation {
            captureGeneration = context.generation
            kept = []
            switch recordPhase {
            case .recording: stopRecording()
            case .capture, .sendingSelection:
                timeout?.cancel()
                recordPhase = .failed(.phoneRequired)
            default: break
            }
        }
        if recordPhase == .idle, let data = UserDefaults.standard.data(forKey: Self.captureKey),
           var capture = try? JSONDecoder().decode(WatchCaptureState.self, from: data),
           capture.metadata.start.generation == captureGeneration, capture.metadata.canTransfer(at: .now) {
            capture.checkTimeout(at: .now)
            recordPhase = .capture(capture.forStorage)
            scheduleTimeout()
        }
        syncCaptures()
    }

    // MARK: - 録音

    func startRecording() async {
        guard recorder == nil else { return }
        resetRecording()
        guard let generation = captureGeneration else {
            recordPhase = .failed(.phoneRequired)
            return
        }
        guard await AVAudioApplication.requestRecordPermission() else {
            Self.logger.error("watch_record_mic_denied")
            recordPhase = .failed(.micDenied)
            return
        }
        guard generation == captureGeneration else {
            recordPhase = .failed(.phoneRequired)
            return
        }
        do {
            try audio.prepare()
            let audioSession = AVAudioSession.sharedInstance()
            try audioSession.setCategory(.playAndRecord, mode: .default)
            try audioSession.setActive(true)
            userStopped = false
            observeInterruptions()
            let start = WatchCaptureStart(generation: generation, startedAt: .now)
            try beginSegmentRecorder()
            recordPhase = .recording(start: start, segment: 1)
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
        do {
            try AVAudioSession.sharedInstance().setActive(false)
        } catch {
            Self.logger.error("watch_audio_session_deactivate_failed")
        }
    }

    func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        guard self.recorder === recorder, case .recording(let start, let segment) = recordPhase else { return }
        self.recorder = nil
        guard flag, let id = audio.captureID(for: recorder.url) else {
            deactivateAudioSession()
            WKInterfaceDevice.current().play(.stop)
            Self.logger.error("watch_record_finish_failed flag=\(flag, privacy: .public)")
            recordPhase = .failed(.sessionFailed)
            return
        }

        let metadata = WatchCaptureMetadata(id: id, start: start, finishedAt: .now)
        do { try audio.enqueue(metadata) }
        catch {
            deactivateAudioSession()
            WKInterfaceDevice.current().play(.stop)
            recordPhase = .failed(.transferUnavailable)
            return
        }
        guard captureGeneration == start.generation else {
            deactivateAudioSession()
            WKInterfaceDevice.current().play(.stop)
            recordPhase = .failed(.phoneRequired)
            return
        }
        requestTransfer(metadata.reference)

        if !userStopped && segment < Self.maxSegments {
            do {
                try beginSegmentRecorder()
                recordPhase = .recording(start: start, segment: segment + 1)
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
        syncCaptures()
        guard case .capture(var capture) = recordPhase else { return }
        guard capture.metadata.canTransfer(at: .now) else {
            kept = []
            recordPhase = .failed(.expired)
            return
        }
        guard capture.phase == .extracting else { return }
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
        guard case .capture(let capture) = recordPhase, capture.metadata.start.generation == captureGeneration else { return }
        let dropped = candidates.map(\.id).filter { !selection.contains($0) }
        guard !dropped.isEmpty else { return }
        guard let session, session.isReachable else {
            recordPhase = .checkSelectionOnPhone
            return
        }
        let reference = capture.metadata.reference
        let message = WatchMessage.keepCandidates(capture: reference, dropped: dropped)
        recordPhase = .sendingSelection(capture.metadata.id)
        session.sendMessage(message.dictionary, replyHandler: { [weak self] response in
            let accepted = WatchMessage(response) == .selectionAccepted(reference)
            Task { @MainActor in
                guard let self, self.recordPhase == .sendingSelection(capture.metadata.id) else { return }
                self.recordPhase = accepted ? .selectionSent : .checkSelectionOnPhone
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
        let context = activationState == .activated && error == nil ? session.receivedApplicationContext : [:]
        Task { @MainActor in
            isReachable = session.isReachable
            applyContext(context)
            if isReachable { send(.requestState) }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in applyContext(applicationContext) }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in
            isReachable = session.isReachable
            if !isReachable, case .capture(let capture) = recordPhase, case .result(.success) = capture.phase {
                kept = []
                recordPhase = .capture(capture.forStorage)
            }
            syncCaptures()
            if isReachable { send(.requestState) }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        Task { @MainActor in receive(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        Task { @MainActor in receive(userInfo) }
    }

    nonisolated func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        guard let error, let metadata = WatchCaptureMetadata(fileTransfer.file.metadata) else { return }
        let code = (error as NSError).code
        Task { @MainActor in
            Self.logger.error("watch_transfer_failed code=\(code, privacy: .public)")
            guard metadata.start.generation == captureGeneration, audio.pending(metadata.reference) != nil,
                  case .capture(var capture) = recordPhase, capture.metadata.reference == metadata.reference else { return }
            capture.transferFailed(id: metadata.id)
            recordPhase = .capture(capture)
        }
    }
}
