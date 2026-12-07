import Foundation
import Observation
import Speech
import WatchConnectivity

/// Apple Watch との橋渡し。Watch からの通話の操作を受け、録音を文字にしてタスク候補を Inbox に入れる。
@MainActor
final class WatchLink: NSObject, @preconcurrency WCSessionDelegate {
    static let shared = WatchLink()

    weak var store: Store? {
        didSet { pushState() }
    }

    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    func start() {
        session?.delegate = self
        session?.activate()
    }

    private var state: WatchMessage {
        var call = WatchCallState()
        if let active = store?.activeCall {
            call.phase = switch active.phase {
            case .connecting: .connecting
            case .talking: .talking
            case .wrappingUp: .wrappingUp
            case .review: .review
            case .failed: .failed
            }
            call.aiTalking = active.aiTalking
            call.micOn = active.micOn
            call.caught = active.caught.map(\.wire)
            call.itemCount = active.items.count
        }
        return .state(nowTask: store?.nowTask?.title, call: call)
    }

    /// 通話やいまやるタスクが変わるたびに、Watch の表示を更新する。
    func pushState() {
        let message = withObservationTracking { state } onChange: { [weak self] in
            Task { @MainActor in self?.pushState() }
        }
        guard let session, session.activationState == .activated, session.isReachable else { return }
        session.sendMessage(message.dictionary, replyHandler: nil)
    }

    private func handle(_ message: WatchMessage) {
        guard let store else { return }
        switch message {
        case .startCall: store.startCall()
        case .endCall: Task { await store.activeCall?.hangUp() }
        case .toggleMic: store.activeCall?.toggleMic()
        case .applyCall:
            Task {
                await store.activeCall?.apply()
                store.activeCall = nil
            }
        case .closeCall:
            if store.activeCall?.phase == .failed { store.activeCall = nil }
        case .keepCandidates(_, let dropped):
            for id in dropped { store.drop(InboxItem(id: id, title: "", symbol: "")) }
        case .requestState, .state, .candidates: break
        }
        pushState()
    }

    private func capture(_ file: URL) async {
        defer { try? FileManager.default.removeItem(at: file) }
        guard let store, let transcript = await Self.transcribe(file), !transcript.isEmpty,
              let response: CaptureResponse = try? await store.api.send("POST", "/v1/capture/extract", ["transcript": transcript]) else {
            session?.sendMessage(WatchMessage.candidates([]).dictionary, replyHandler: nil)
            return
        }
        var candidates: [WatchCandidate] = []
        for task in response.tasks {
            let input = NewTaskInput(title: String(task.title.prefix(120)), dueAt: task.dueAt.flatMap(Timestamp.parse),
                                     minutes: task.minutes, status: "inbox", source: "watch")
            if let created: TaskDTO = try? await store.api.send("POST", "/v1/tasks", input) {
                candidates.append(WatchCandidate(id: created.id, title: created.title, minutes: task.minutes))
            }
        }
        await store.load()
        session?.sendMessage(WatchMessage.candidates(candidates).dictionary, replyHandler: nil)
    }

    /// 音声は iPhone の中で文字にする。端末内の認識が使えないときは、文字にしない。
    static func transcribe(_ file: URL) async -> String? {
        let allowed = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
        }
        guard allowed, let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ja-JP")),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { return nil }
        let request = SFSpeechURLRecognitionRequest(url: file)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        return await withCheckedContinuation { continuation in
            var finished = false
            recognizer.recognitionTask(with: request) { result, error in
                guard !finished, error != nil || result?.isFinal == true else { return }
                finished = true
                continuation.resume(returning: result?.bestTranscription.formattedString)
            }
        }
    }

    // MARK: - WCSessionDelegate

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        pushState()
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    func sessionReachabilityDidChange(_ session: WCSession) {
        pushState()
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        if let message = WatchMessage(message) { handle(message) }
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        if let message = WatchMessage(message) { handle(message) }
        replyHandler(state.dictionary)
    }

    func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard file.metadata?[WatchMessage.captureKey] != nil else { return }
        let kept = FileManager.default.temporaryDirectory.appending(path: "capture-\(UUID().uuidString).m4a")
        guard (try? FileManager.default.moveItem(at: file.fileURL, to: kept)) != nil else { return }
        Task { await capture(kept) }
    }
}
