import AVFAudio
import Combine
import ElevenLabs
import LiveKit
import os
import SwiftUI

/// 1 回の通話。つなぐ → 話す → 終える → 拾ったものを確かめて反映する。
@MainActor
@Observable
final class CallSession: Identifiable {
    enum Phase: Equatable {
        case connecting, talking, wrappingUp, review, failed
    }

    private enum TranscriptSource { case live, saved }
    /// 抽出はモデルの応答待ちで 10 秒を超える。通常の 30 秒では長い通話が切れる。
    static let finishTimeout: TimeInterval = 90
    static let logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "call")
    let id = UUID()
    let kind: CallKind
    let invitation: CallInvitation?
    let lastFocusAtAnswer: Date?
    private(set) var shortCall: ShortCall?
    private(set) var eveningSummary: String?
    private(set) var phase: Phase = .connecting
    private(set) var startFailure: StartFailure?
    var seconds = 0
    private(set) var lines: [CallLine] = []
    private(set) var aiTalking = false
    private(set) var caught: [ReviewGroup] = []
    private(set) var micOn = true
    private(set) var speakerOn = false
    var items: [ReviewItem] = []
    var requiresPhoneReview: Bool { items.contains { !$0.canApply || $0.pause != nil || $0.needsConfirmation || $0.section == .drop } }
    /// 通話のまとめに失敗した理由。nil でなければ確認画面に出し、やり直せるようにする。
    private(set) var finishFailure: String?
    private(set) var degradedNote: String?
    private(set) var applyFailure: String?
    private(set) var isApplying = false
    private(set) var decomposeFailedCount = 0
    private(set) var hasApplied = false
    let reviewOwner: UUID?
    private(set) var reflected: [ReviewItem] = []
    private var acceptedReview: (selection: ReviewSelection, response: CallApplyResponse)?
    var selectionLocked: Bool { acceptedReview != nil }
    private(set) var noted: [NotedItem] = []
    private(set) var callID: UUID?

    @ObservationIgnored let store: Store
    @ObservationIgnored private var callBrainToken: String?
    var hasPendingCallBrain: Bool { callBrainToken != nil }
    @ObservationIgnored var shortTimeout: Task<Void, Never>?
    @ObservationIgnored private var callKitID: UUID?
    @ObservationIgnored private var conversation: Conversation?
    @ObservationIgnored private var disconnectedDuringStart = false
    @ObservationIgnored private var subscriptions = Set<AnyCancellable>()
    @ObservationIgnored private var unfinished: (record: TranscriptRecord, source: TranscriptSource)?
    @ObservationIgnored var answeredTools = Set<String>()
    @ObservationIgnored var slotTools = CallSlotTools()

    init(kind: CallKind, store: Store, callKitID: UUID? = nil, invitation: CallInvitation? = nil) {
        reviewOwner = store.profile?.userId ?? store.database.owner
        self.kind = kind
        self.invitation = invitation
        lastFocusAtAnswer = store.focusTracker.lastStart
        shortCall = invitation?.shortCall
        self.store = store
        self.callKitID = callKitID
    }

    /// まとめは済んだが、まだ確かめていない項目を出し直す。
    convenience init(reviewing pending: PendingReview, store: Store) {
        self.init(kind: CallKind(rawValue: pending.call.kind) ?? .manual, store: store)
        phase = .review
        callID = pending.call.id
        items = store.reviewItems(pending.items, for: pending.call)
    }

    /// まとめが済んでいない通話を、端末に残した記録からやり直す。
    convenience init(resuming record: TranscriptRecord, store: Store) {
        self.init(kind: .manual, store: store)
        phase = .wrappingUp
        callID = UUID(uuidString: record.callId)
        noted = record.noted ?? []
        unfinished = (record, .saved)
    }

    func owns(callKitID id: UUID) -> Bool { callKitID == id }

    func start(requestMicrophone: () async -> Bool) async {
        let started = ContinuousClock.now
        let outgoing = callKitID == nil
        scheduleShortEnd(started: started)
        var stage = CallStartStage.microphone
        do {
            guard await requestMicrophone() else { throw CallFailure.micDenied }
            guard phase == .connecting else { return }
            if outgoing {
                stage = .callKit
                let id = try await CallKitService.shared.startOutgoing()
                guard phase == .connecting else {
                    CallKitService.shared.end(id)
                    return
                }
                callKitID = id
            }
            stage = .api
            let input = await store.preparedCallStart(kind: kind, invitation: invitation)
            guard phase == .connecting else { return }
            let response: CallStartResponse = try await store.api.send("POST", "/v1/calls", input)
            guard phase == .connecting else { return }
            prepareCall(response)
            scheduleShortEnd(started: started)
            stage = .voice
            ElevenLabs.configure(.init(logLevel: .error, debugMode: false))
            LiveKitSDK.disableLogging()
            let conversation = try await ElevenLabs.startConversation(auth: .conversationToken(response.conversationToken),
                                                                      config: configuration(response: response, started: started))
            guard phase == .connecting else {
                await conversation.endConversation()
                return
            }
            if disconnectedDuringStart {
                failStart(.voiceConnect, at: .voice, since: started)
                await conversation.endConversation()
                return
            }
            self.conversation = conversation
            subscriptions = observe(conversation) { [weak self] in self?.aiTalking = $0 }
            if outgoing, let callKitID { CallKitService.shared.reportConnected(callKitID) }
            phase = .talking
            scheduleShortEnd(started: started, connected: .now)
        } catch {
            guard phase == .connecting else { return }
            failStart(CallFailure.classify(error, at: stage), at: stage, since: started)
        }
    }

    func prepareCall(_ response: CallStartResponse) {
        callID = response.callId
        slotTools = CallSlotTools(context: response.slotContext)
        callBrainToken = response.callBrainToken
        if let subject = response.shortCallKind { shortCall = ShortCall(rawValue: subject) ?? .unknown }
        if kind == .evening {
            eveningSummary = response.voiceVariables["verified_plan_summary"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    private func failStart(_ reason: CallFailure, at stage: CallStartStage, since started: ContinuousClock.Instant) {
        shortTimeout?.cancel()
        shortTimeout = nil
        callBrainToken = nil
        let milliseconds = Int64(started.duration(to: .now) / .milliseconds(1))
        startFailure = StartFailure(reason: reason, stage: stage, elapsedMilliseconds: milliseconds)
        phase = .failed
        let kind = stage == .callKit ? reason.diagnosticCode : reason.kindCode
        let status = reason.httpStatus.map(String.init) ?? "-"
        let serverCode = reason.serverCode ?? "-"
        Self.logger.error("kind=\(kind, privacy: .public) http=\(status, privacy: .public) server_code=\(serverCode, privacy: .public) stage=\(stage.rawValue, privacy: .public) elapsed_ms=\(milliseconds, privacy: .public)")
        if let callKitID { CallKitService.shared.end(callKitID) }
    }

    func voiceDisconnected(since started: ContinuousClock.Instant) async {
        if phase == .connecting {
            disconnectedDuringStart = true
        } else if phase == .talking, conversation?.conversationMetadata == nil, lines.isEmpty {
            subscriptions.removeAll()
            conversation = nil
            failStart(.voiceConnect, at: .voice, since: started)
        } else {
            await hangUp()
        }
    }

    func keepNote(_ item: NotedItem, group: ReviewGroup) -> Bool {
        if let candidate = item.candidateId, noted.contains(where: { $0.candidateId == candidate }) { return true }
        let existing = noted.firstIndex { $0.group == item.group && $0.title == item.title && $0.candidateId == nil }
        guard existing != nil || noted.count < Self.notedLimit else { return false }
        if group == .plan, let start = item.startAt {
            slotTools.reserve(start: start, rest: item.title == "休息")
        }
        if let existing {
            if item.candidateId != nil {
                noted[existing] = item
                return true
            }
            if let due = item.dueAt { noted[existing].dueAt = due }
            if noted[existing].startAt == nil { noted[existing].startAt = item.startAt }
            return true
        }
        noted.append(item)
        withAnimation(.easeOut(duration: 0.28)) { caught.append(group) }
        return true
    }

    func append(_ text: String, fromAI: Bool) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, phase == .talking || phase == .connecting else { return }
        withAnimation(.easeOut(duration: 0.28)) { lines.append(CallLine(fromAI: fromAI, text: trimmed)) }
    }

    func toggleMic() {
        micOn.toggle()
        let muted = !micOn
        Task { try? await conversation?.setMuted(muted) }
    }

    func toggleSpeaker() {
        speakerOn.toggle()
        guard conversation != nil else { return }
        try? AVAudioSession.sharedInstance().overrideOutputAudioPort(speakerOn ? .speaker : .none)
    }

    func hangUp() async {
        guard phase == .talking || phase == .connecting else { return }
        let wasTalking = phase == .talking
        shortTimeout?.cancel()
        shortTimeout = nil
        phase = .wrappingUp
        let wasPrompt = wasTalking && shortCall == .action && store.activeCall === self
        if shortCall != nil { store.closeCall(self) }
        defer { if wasPrompt { returnFromShortCall() } }
        subscriptions.removeAll()
        let conversationID = conversation?.conversationMetadata?.conversationId
        if let callKitID { CallKitService.shared.end(callKitID) }
        if wasTalking, let callID, !lines.isEmpty || !noted.isEmpty {
            let transcript = lines.map { "\($0.fromAI ? "キャラクター" : "本人"): \($0.text)" }.joined(separator: "\n")
            let record = TranscriptRecord(callId: callID.uuidString, at: .now, text: transcript, conversationId: conversationID, noted: noted)
            do { try store.database.save(record, callBrainToken: callBrainToken) }
            catch { Self.logger.error("transcript_save_failed") }
            unfinished = (record, .live)
        }
        await conversation?.endConversation()
        conversation = nil
        guard unfinished != nil else {
            callBrainToken = nil
            phase = lines.isEmpty ? .failed : .review
            return
        }
        await finish()
    }

    /// 通話の記録を送り、拾ったものを受け取る。失敗しても記録は端末に残り、同じ内容でやり直せる。
    func finish() async {
        guard reviewIsCurrent else { phase = .review; return }
        guard let callID, let (record, source) = unfinished,
              store.summarizingCallIDs.insert(record.callId).inserted else { return }
        defer { store.summarizingCallIDs.remove(record.callId) }
        phase = .wrappingUp
        var latest: PendingReview?
        do {
            let marker = try source == .saved ? store.database.callBrainToken(for: record.callId) : callBrainToken
            let input = CallFinishInput(conversationId: record.conversationId, noted: noted,
                                        transcript: record.text.clipped(toUTF16: Self.transcriptLimit), callBrainToken: marker)
            let finished = try await store.api.finishCall(callID, input: input, timeout: Self.finishTimeout)
            guard store.summarizingCallIDs.contains(record.callId) else { callBrainToken = nil; phase = .review; return }
            if CallRemember.enabled {
                guard reviewIsCurrent, finished.call.id == callID else { throw CancellationError() }
                reflected = CallRemember.rows(finished.items, callID: callID)
                    .filter { $0.accepted == true }.compactMap { ReviewItem($0) }.filter { $0.localBlock == nil }
            }
            items = store.reviewItems(finished.items, for: finished.call.id == callID ? finished.call : nil)
            store.checkAgreements(callID: callID, at: record.at, notes: noted, reviewed: items)
            if finished.call.id == callID {
                var result = finished
                if CallRemember.enabled { result.items = CallRemember.rows(finished.items, callID: callID).filter { $0.accepted == nil } }
                latest = store.keepCallResult(result, reviewed: items, at: record.at)
            }
            let reason = finished.degraded == true ? "まとめ未完了 \(finished.degradedReason ?? "")" : nil
            degradedNote = reason
            finishFailure = items.isEmpty ? reason : nil
            if finished.call.endedAt != nil { forgetTranscript(callID) }
        } catch {
            let note = APIClient.Failure.note(for: error)
            degradedNote = nil
            finishFailure = note
            Self.logger.error("finish_failed note=\(note, privacy: .public)")
        }
        await store.refreshCalls(including: latest)
        phase = .review
    }

    /// サーバーがまとめ終えたら、端末の文字起こしはもう要らない。字幕だけを残さずに消す。
    private func forgetTranscript(_ callID: UUID) {
        do {
            try store.database.removeTranscript(callId: callID)
        } catch {
            Self.logger.error("transcript_remove_failed")
        }
        callBrainToken = nil
        unfinished = nil
    }

    private func reloadItems() async {
        guard let callID else { return }
        if unfinished != nil && !items.contains(where: { $0.group == .memory }) { return await finish() }
        do { items = try await store.refreshedReview(callID: callID, keeping: items) }
        catch { applyFailure = "確認を読み込めませんでした" }
    }

    /// やり直さずに、端末に残した記録を消す。
    func discard() async {
        guard let callID, !store.summarizingCallIDs.contains(callID.uuidString) else { return }
        forgetTranscript(callID)
        await store.refreshCalls()
    }

    /// 反映しないと決めた。全部を見送ったことをサーバーに伝える。届かなければ、通話の画面に確かめていない項目として残る。
    func skipAll() async {
        guard reviewIsCurrent, let callID, phase == .review, finishFailure == nil, !items.isEmpty,
              !isApplying, !selectionLocked, !hasApplied else { return }
        isApplying = true
        defer { isApplying = false }
        applyFailure = nil
        do {
            _ = try await store.api.applyCall(callID, accepting: [])
            hasApplied = true
            store.removeLocalReview(callID)
            forgetTranscript(callID)
        } catch APIClient.Failure.server(409, _) { return await reloadItems() }
        catch { applyFailure = "返事を確認できませんでした" }
        await store.refreshCalls()
    }

    func apply(fromWatch: Bool = false) async -> Bool {
        guard reviewIsCurrent else { return false }
        guard !fromWatch || !requiresPhoneReview else { return false }
        guard let callID, phase == .review, finishFailure == nil, !isApplying, !hasApplied else { return false }
        refreshPauseOption()
        isApplying = true
        defer { isApplying = false }
        applyFailure = nil
        if acceptedReview == nil {
            let selection = ReviewSelection(items)
            do {
                let response = try await store.api.applyCall(callID, accepting: selection.ids, timeout: Self.finishTimeout)
                guard reviewIsCurrent else { return false }
                guard response.applied == selection.ids.count else {
                    applyFailure = "選んだ\(selection.ids.count)件のうち\(response.applied)件だけ反映されました"
                    return false
                }
                store.recordCallProgress(items, accepting: selection.ids)
                acceptedReview = (selection, response)
            } catch APIClient.Failure.server(409, let code) {
                if code == "conflict", items.contains(where: { $0.on && $0.isProgress }),
                   !items.contains(where: { $0.on && $0.memoryChange != nil }) {
                    for index in items.indices where items[index].isProgress { items[index].on = false }
                    applyFailure = "作業の状態が変わったため、進み具合の選択を外しました。ほかの項目を確認してください。"
                } else {
                    await reloadItems()
                    for index in items.indices where items[index].isProgress { items[index].pause?.selected = false }
                }
                return false
            } catch {
                applyFailure = APIClient.Failure.note(for: error)
                return false
            }
        }
        guard let (selection, response) = acceptedReview else { return false }
        do {
            try store.memory.remember(selection.memories, changes: selection.memoryChanges)
        } catch {
            applyFailure = "このiPhoneの記憶を更新できませんでした。もう一度お試しください"
            return false
        }
        do {
            if let context = response.contextId { _ = try store.place(response.structured, as: context, topic: .context) }
            try await store.applyCallPreferences(selection.rules, localBlocks: selection.localBlocks)
        } catch {
            applyFailure = "時間の設定を保存できませんでした。もう一度お試しください"
            return false
        }
        store.removeLocalReview(callID)
        forgetTranscript(callID)
        if selection.ids.count == selection.rules.count, store.profile != nil { await store.refreshCalls() }
        else { await store.load() }
        applyFailure = await finishPreferences(selection, fromWatch: fromWatch)
        guard applyFailure == nil, reviewIsCurrent else { return false }
        if CallRemember.enabled { reflected += items.filter { $0.canApply && $0.on } }
        hasApplied = true
        decomposeFailedCount = response.decomposeFailed?.count ?? 0
        return true
    }

    #if DEBUG
    convenience init(sampleLines: [CallLine], notes: [NotedItem], store: Store, talking: Bool = false,
                     failure: String? = nil, kind: CallKind = .manual, invitation: CallInvitation? = nil) {
        self.init(kind: invitation?.kind ?? kind, store: store, invitation: invitation)
        callID = UUID()
        seconds = shortCall == nil ? 185 : 0
        caught = [.task, .plan, .task, .memory]
        noted = notes
        lines = sampleLines
        aiTalking = talking
        finishFailure = failure
        phase = failure == nil ? .talking : .review
    }
    #endif
}
