import Foundation
import Observation
import UIKit
import WatchConnectivity

/// Apple Watch との橋渡し。Watch からの通話の操作を受け、録音を文字にしてタスク候補を Inbox に入れる。
@MainActor
final class WatchLink: NSObject, WCSessionDelegate {
    static let shared = WatchLink()

    let captures = WatchCaptureLibrary(directory: URL.applicationSupportDirectory.appending(path: "WatchCaptures"))
    private weak var store: Store?
    private var processing: [UUID: (task: Task<Void, Never>, background: UIBackgroundTaskIdentifier)] = [:]

    func attach(store: Store?, owner: UUID?, signingOut: Bool = false) {
        if signingOut || captures.owner != owner {
            for id in Array(processing.keys) { endProcessing(id) }
        }
        self.store = nil
        do {
            try captures.attach(owner: owner, signingOut: signingOut)
            self.store = store
            flushReplies()
        } catch {
            WatchCaptureProcessor.log.error("capture_owner_cleanup_failed")
        }
        resumePending()
        pushState()
    }

    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    func start() {
        session?.delegate = self
        session?.activate()
    }

    private func syncSpeechReadiness() {
        guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        do {
            try session.updateApplicationContext([WatchCaptureMetadata.speechReadyKey: CapturePermissions.isSpeechReady])
        } catch {
            WatchCaptureProcessor.log.error("watch_context_update_failed")
        }
    }

    @discardableResult
    func requestSpeechAccess() async -> Bool {
        let granted = await CapturePermissions.requestSpeechAuthorization() == .authorized
        resumePending()
        return granted
    }

    func resumePending() {
        syncSpeechReadiness()
        guard store != nil else { return }
        let authorized = CapturePermissions.speechStatus == .authorized
        for id in captures.resumableIDs(speechAuthorized: authorized) {
            retry(id)
        }
    }

    func resumePendingAndWait() async {
        resumePending()
        let tasks = processing.values.map(\.task)
        for task in tasks {
            if Task.isCancelled { break }
            await task.value
        }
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
            call.requiresPhoneReview = active.requiresPhoneReview
            call.itemCount = active.requiresPhoneReview ? 0 : active.items.count
        }
        return .state(nowTask: store?.watchActionTitle, call: call)
    }

    /// 通話や取り組む行動が変わるたびに、Watch の表示を更新する。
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
                guard let session = store.activeCall, await session.apply(fromWatch: true), store.activeCall === session else { return }
                store.activeCall = nil
            }
        case .closeCall:
            if store.activeCall?.phase == .failed { store.activeCall = nil }
        case .keepCandidates(_, let dropped):
            for id in dropped { store.drop(InboxItem(id: id, title: "", symbol: "")) }
        case .requestState, .state, .candidates, .captureResult: break
        }
        pushState()
    }

    func retry(_ id: UUID) {
        do {
            guard let store, let entry = try captures.begin(id) else { return }
            let background = UIApplication.shared.beginBackgroundTask(withName: "WatchCapture") { [weak self] in
                guard let self, processing[id] != nil else { return }
                let recording = WatchCaptureProcessor.logID(id)
                let stage = captures.entry(id)?.savedTranscript == nil ? "transcribe" : "extract"
                WatchCaptureProcessor.log.info("capture_deferred_timeout recording=\(recording, privacy: .public) stage=\(stage, privacy: .public)")
                deferCapture(id)
            }
            if background == .invalid && UIApplication.shared.applicationState != .active {
                let recording = WatchCaptureProcessor.logID(id)
                WatchCaptureProcessor.log.info("capture_deferred_no_bg recording=\(recording, privacy: .public)")
                deferCapture(id)
                return
            }
            let savedTranscript = entry.savedTranscript
            let file = captures.audioURL(id)
            let task = Task { [weak self] in
                guard !Task.isCancelled else { return }
                let result = await WatchCaptureProcessor.processDetailed(
                    id: id,
                    savedTranscript: savedTranscript,
                    onTranscribed: { text in
                        self?.saveTranscript(id, transcript: text)
                    },
                    transcribe: { await CaptureSpeech.transcribe(file) },
                    registerChunk: { chunkID, chunkText in
                        guard self?.store === store else { throw APIClient.Failure.signedOut(response: nil) }
                        let rows = try await store.api.registerCapture(chunkID, transcript: chunkText)
                        try Task.checkCancellation()
                        guard self?.store === store else { throw APIClient.Failure.signedOut(response: nil) }
                        store.mergeTasks(rows)
                        return rows.map { WatchCandidate(id: $0.id, title: $0.title) }
                    }
                )
                guard let self, !Task.isCancelled else { return }
                if result.deferred {
                    deferCapture(id, transcript: result.transcript)
                } else {
                    complete(id, outcome: result.outcome, detail: result.detail)
                    endProcessing(id)
                }
            }
            processing[id] = (task, background)
        } catch {
            WatchCaptureProcessor.log.error("capture_begin_failed")
        }
    }

    private func saveTranscript(_ id: UUID, transcript: String) {
        do {
            try captures.saveTranscript(id, transcript: transcript)
        } catch {
            WatchCaptureProcessor.log.error("capture_transcript_save_failed")
        }
    }

    private func deferCapture(_ id: UUID, transcript: String? = nil) {
        endProcessing(id)
        do {
            try captures.deferProcessing(id, transcript: transcript)
        } catch {
            WatchCaptureProcessor.log.error("capture_defer_failed")
        }
    }

    private func endProcessing(_ id: UUID) {
        guard let work = processing.removeValue(forKey: id) else { return }
        work.task.cancel()
        if work.background != .invalid {
            UIApplication.shared.endBackgroundTask(work.background)
        }
    }

    func deleteRecording(_ id: UUID) {
        do {
            try captures.remove(id)
            endProcessing(id)
        } catch {
            WatchCaptureProcessor.log.error("capture_delete_failed")
        }
    }

    private func complete(_ id: UUID, outcome: CaptureOutcome, detail: CaptureFailureDetail?) {
        do {
            try captures.finish(id, outcome: outcome, detail: detail)
        } catch {
            WatchCaptureProcessor.log.error("capture_save_failed")
        }
        flushReplies()
    }

    private func flushReplies() {
        guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        for entry in captures.pendingReplies {
            guard let outcome = entry.outcome else { continue }
            let start = ContinuousClock.now
            let reply = WatchCaptureReply(id: entry.id, attempt: entry.attempt, outcome: outcome, detail: entry.detail)
            let payload = WatchMessage.captureResult(reply).dictionary
            session.transferUserInfo(payload)
            if session.isReachable { session.sendMessage(payload, replyHandler: nil) }
            let elapsed = WatchCaptureProcessor.milliseconds(since: start)
            let total = max(0, Date.now.timeIntervalSince(entry.finishedAt) * 1_000)
            let recording = WatchCaptureProcessor.logID(entry.id)
            WatchCaptureProcessor.log.info("reply_enqueue recording=\(recording, privacy: .public) ms=\(elapsed, privacy: .public) total_ms=\(total, privacy: .public) result=\(outcome.logCode, privacy: .public)")
            do {
                try captures.didQueueReply(entry.id)
            } catch {
                WatchCaptureProcessor.log.error("reply_state_save_failed")
            }
        }
    }

    private func receive(file: URL, metadata: WatchCaptureMetadata, receivedAt: Date) {
        do {
            guard try captures.receive(file: file, metadata: metadata, receivedAt: receivedAt) else { return }
            if store == nil {
                try captures.deferProcessing(metadata.id)
                let recording = WatchCaptureProcessor.logID(metadata.id)
                WatchCaptureProcessor.log.info("capture_deferred_before_store recording=\(recording, privacy: .public)")
            } else {
                retry(metadata.id)
            }
        } catch {
            WatchCaptureProcessor.log.error("capture_receive_failed")
        }
    }

    // MARK: - WCSessionDelegate

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        Task { @MainActor in
            syncSpeechReadiness()
            flushReplies()
            pushState()
        }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in
            syncSpeechReadiness()
            flushReplies()
            pushState()
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard let message = WatchMessage(message) else { return }
        Task { @MainActor in handle(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        let message = WatchMessage(message)
        Task { @MainActor in
            if let message { handle(message) }
            replyHandler(state.dictionary)
        }
    }

    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard file.metadata?[WatchMessage.captureKey] as? Bool == true else { return }
        let receivedAt = Date.now
        let metadata: WatchCaptureMetadata
        if let timed = WatchCaptureMetadata(file.metadata) {
            metadata = timed
            let transferMs = max(0, receivedAt.timeIntervalSince(timed.finishedAt) * 1_000)
            let recording = WatchCaptureProcessor.logID(timed.id)
            WatchCaptureProcessor.log.info("receive recording=\(recording, privacy: .public) transfer_ms=\(transferMs, privacy: .public)")
        } else {
            metadata = WatchCaptureMetadata(id: UUID(), finishedAt: receivedAt)
            WatchCaptureProcessor.log.info("receive missing_recording_time")
        }
        let url = file.fileURL
        if Thread.isMainThread {
            MainActor.assumeIsolated { receive(file: url, metadata: metadata, receivedAt: receivedAt) }
        } else {
            DispatchQueue.main.sync { receive(file: url, metadata: metadata, receivedAt: receivedAt) }
        }
    }
}
