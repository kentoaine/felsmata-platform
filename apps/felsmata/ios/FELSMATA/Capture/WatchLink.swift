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
        let attachedOwner = store == nil || store?.database.owner == owner ? owner : nil
        if signingOut || captures.owner != attachedOwner {
            for id in Array(processing.keys) { endProcessing(id) }
        }
        self.store = nil
        do {
            try captures.attach(owner: attachedOwner, signingOut: signingOut)
            if captures.owner != nil { self.store = store }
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

    private func syncCaptureContext() {
        guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        let context = WatchCaptureContext(generation: captures.captureGeneration, speechReady: CapturePermissions.isSpeechReady)
        for transfer in session.outstandingUserInfoTransfers {
            guard let message = WatchMessage(transfer.userInfo) else { continue }
            if case .captureResult = message, message.backgroundNotice != message {
                transfer.cancel()
            } else if let generation = message.captureGeneration, generation != context.generation {
                transfer.cancel()
            }
        }
        do {
            try session.updateApplicationContext(context.dictionary)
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
        syncCaptureContext()
        guard store != nil else { return }
        do { try captures.removeExpired() }
        catch { WatchCaptureProcessor.log.error("capture_expiry_cleanup_failed") }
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
        case .requestState, .state, .captureSync, .sendCapture, .captureReceived, .captureUpdated,
             .captureResult, .reviewCapture, .keepCandidates, .selectionAccepted: break
        }
        pushState()
    }

    func setAutomaticExtraction(_ enabled: Bool) throws {
        if !enabled {
            for id in Array(processing.keys) where captures.entry(id)?.hasSavedTranscript == true {
                deferCapture(id)
            }
        }
        try captures.setAutomaticExtraction(enabled)
    }

    func retry(_ id: UUID, approved: CaptureReview? = nil) {
        do {
            if approved != nil, !captures.mayExtract(id, approved: approved) { return }
            guard let store, let entry = try captures.begin(id), let reference = entry.reference else { return }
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
            let recordedOn = entry.recordedOn
            let file = captures.audioURL(id)
            let task = Task { [weak self] in
                guard !Task.isCancelled else { return }
                let result = await WatchCaptureProcessor.processDetailed(
                    id: id,
                    savedTranscript: savedTranscript,
                    onTranscribed: { text in
                        guard self?.store === store else { return }
                        self?.saveTranscript(id, transcript: text)
                    },
                    mayRegister: {
                        self?.store === store && self?.captures.mayExtract(id, approved: approved) == true
                    },
                    transcribe: { await CaptureSpeech.transcribe(file) },
                    registerChunk: { chunkID, chunkText in
                        guard self?.store === store else { throw APIClient.Failure.signedOut(response: nil) }
                        let rows = try await store.api.registerCapture(chunkID, transcript: chunkText, recordedOn: recordedOn)
                        try Task.checkCancellation()
                        guard self?.store === store, self?.captures.mayExtract(id, approved: approved) == true else {
                            throw CancellationError()
                        }
                        store.mergeTasks(rows)
                        return rows.map { WatchCandidate(id: $0.id, title: $0.title) }
                    }
                )
                guard let self, !Task.isCancelled else { return }
                if result.deferred {
                    deferCapture(id, transcript: result.transcript)
                    if captures.review(id) != nil { notifyWatch(.reviewCapture(reference)) }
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
        endProcessing(id)
        do {
            try captures.remove(id)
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

    @discardableResult
    private func notifyWatch(_ message: WatchMessage) -> Bool {
        guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
              let notice = message.backgroundNotice, let generation = captures.captureGeneration,
              notice.captureGeneration == generation else { return false }
        let payload = notice.dictionary
        session.transferUserInfo(payload)
        if session.isReachable { session.sendMessage(payload, replyHandler: nil) }
        return true
    }

    private func flushReplies() {
        for entry in captures.pendingReplies {
            guard let outcome = entry.outcome, let reference = entry.reference, let reply = captures.sync(reference) else { continue }
            let start = ContinuousClock.now
            guard notifyWatch(reply) else { return }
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
            if captures.captureGeneration == metadata.start.generation { notifyWatch(.captureReceived(metadata.reference)) }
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
            syncCaptureContext()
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
            syncCaptureContext()
            flushReplies()
            pushState()
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard let message = WatchMessage(message) else { return }
        Task { @MainActor in handle(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        guard let message = WatchMessage(message) else {
            replyHandler([:])
            return
        }
        Task { @MainActor in
            switch message {
            case .captureSync(let reference):
                replyHandler(captures.sync(reference)?.dictionary ?? [:])
            case .keepCandidates(let reference, let dropped):
                guard let store, captures.canDrop(dropped, from: reference) else {
                    replyHandler([:])
                    return
                }
                let selected = Set(dropped)
                let items = store.inbox.filter { selected.contains($0.id) }
                guard items.count == dropped.count else {
                    replyHandler([:])
                    return
                }
                for item in items { store.drop(item) }
                replyHandler(WatchMessage.selectionAccepted(reference).dictionary)
            default:
                handle(message)
                replyHandler(state.dictionary)
            }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        guard case .captureSync(let reference) = WatchMessage(userInfo) else { return }
        Task { @MainActor in
            if let response = captures.sync(reference) { notifyWatch(response) }
        }
    }

    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard let metadata = WatchCaptureMetadata(file.metadata) else { return }
        let receivedAt = Date.now
        let url = file.fileURL
        if Thread.isMainThread {
            MainActor.assumeIsolated { receive(file: url, metadata: metadata, receivedAt: receivedAt) }
        } else {
            DispatchQueue.main.sync { receive(file: url, metadata: metadata, receivedAt: receivedAt) }
        }
    }
}
