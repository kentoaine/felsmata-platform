import Foundation
import WatchConnectivity

extension WatchModel {
    func syncCaptures() {
        let now = Date.now
        audio.removeExpired(at: now)
        guard let session, session.activationState == .activated else { return }
        for transfer in session.outstandingFileTransfers where transfer.file.metadata?[WatchMessage.captureKey] as? Bool == true {
            guard let metadata = WatchCaptureMetadata(transfer.file.metadata),
                  metadata.start.generation == captureGeneration, metadata.canTransfer(at: now) else {
                transfer.cancel()
                continue
            }
        }
        for transfer in session.outstandingUserInfoTransfers {
            if case .captureSync(let reference) = WatchMessage(transfer.userInfo),
               reference.generation != captureGeneration {
                transfer.cancel()
            }
        }
        let pending = audio.pending(for: captureGeneration, at: now)
        for metadata in pending { requestTransfer(metadata.reference) }
        if session.isReachable, case .capture(let capture) = recordPhase,
           capture.metadata.start.generation == captureGeneration, capture.metadata.canTransfer(at: now),
           !pending.contains(where: { $0.id == capture.metadata.id }) {
            send(.captureSync(capture.metadata.reference))
        }
    }

    func requestTransfer(_ reference: WatchCaptureReference) {
        guard reference.generation == captureGeneration, let session, session.activationState == .activated,
              !isTransferring(reference, in: session) else { return }
        let request = WatchMessage.captureSync(reference)
        guard session.isReachable else {
            enqueueRequest(reference)
            return
        }
        session.sendMessage(request.dictionary, replyHandler: { [weak self] reply in
            Task { @MainActor in self?.receive(reply) }
        }, errorHandler: { [weak self] _ in
            Task { @MainActor in self?.enqueueRequest(reference) }
        })
    }

    private func enqueueRequest(_ reference: WatchCaptureReference) {
        guard reference.generation == captureGeneration, let session, session.activationState == .activated,
              audio.pending(reference) != nil else { return }
        let request = WatchMessage.captureSync(reference)
        guard !session.outstandingUserInfoTransfers.contains(where: { WatchMessage($0.userInfo) == request }) else { return }
        session.transferUserInfo(request.dictionary)
    }

    private func isTransferring(_ reference: WatchCaptureReference, in session: WCSession) -> Bool {
        session.outstandingFileTransfers.contains { WatchCaptureMetadata($0.file.metadata)?.reference == reference }
    }

    func transferRecording(_ reference: WatchCaptureReference) {
        guard reference.generation == captureGeneration, let session, session.activationState == .activated,
              let metadata = audio.pending(reference), !isTransferring(reference, in: session) else { return }
        session.transferFile(audio.url(for: reference.id), metadata: metadata.dictionary)
    }
}
