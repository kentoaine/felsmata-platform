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

    struct StartFailure {
        let reason: CallFailure
        let stage: CallStartStage
        let elapsedMilliseconds: Int64
    }

    /// 抽出はモデルの応答待ちで 10 秒を超える。通常の 30 秒では長い通話が切れる。
    static let finishTimeout: TimeInterval = 90
    static let logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "call")
    let id = UUID()
    let kind: CallKind
    private(set) var phase: Phase = .connecting
    private(set) var startFailure: StartFailure?
    var seconds = 0
    private(set) var lines: [CallLine] = []
    private(set) var aiTalking = false
    private(set) var caught: [ReviewGroup] = []
    private(set) var micOn = true
    private(set) var speakerOn = false
    var items: [ReviewItem] = []
    var requiresPhoneReview: Bool { items.contains { !$0.canApply || $0.pause != nil } }
    /// 通話のまとめに失敗した理由。nil でなければ確認画面に出し、やり直せるようにする。
    private(set) var finishFailure: String?
    private(set) var degradedNote: String?
    private(set) var applyFailure: String?
    private(set) var isApplying = false
    private(set) var decomposeFailedCount = 0
    private var hasApplied = false
    private var acceptedReview: (selection: ReviewSelection, response: CallApplyResponse)?
    var selectionLocked: Bool { acceptedReview != nil }
    private(set) var noted: [NotedItem] = []
    private(set) var callID: UUID?

    @ObservationIgnored private let store: Store
    @ObservationIgnored private var callKitID: UUID?
    @ObservationIgnored private var conversation: Conversation?
    @ObservationIgnored private var disconnectedDuringStart = false
    @ObservationIgnored private var subscriptions = Set<AnyCancellable>()
    @ObservationIgnored private var unfinished: TranscriptRecord?
    @ObservationIgnored var answeredTools = Set<String>()
    @ObservationIgnored var slotTools = CallSlotTools()

    init(kind: CallKind, store: Store, callKitID: UUID? = nil) {
        self.kind = kind
        self.store = store
        self.callKitID = callKitID
    }

    /// まとめは済んだが、まだ確かめていない項目を出し直す。
    init(reviewing pending: PendingReview, store: Store) {
        kind = CallKind(rawValue: pending.call.kind) ?? .manual
        self.store = store
        phase = .review
        callID = pending.call.id
        items = store.reviewItems(pending.items, for: pending.call)
    }

    /// まとめが済んでいない通話を、端末に残した記録からやり直す。
    init(resuming record: TranscriptRecord, store: Store) {
        kind = .manual
        self.store = store
        phase = .wrappingUp
        callID = UUID(uuidString: record.callId)
        noted = record.noted ?? []
        unfinished = record
    }

    func owns(callKitID id: UUID) -> Bool { callKitID == id }

    func start(requestMicrophone: () async -> Bool = { await AVAudioApplication.requestRecordPermission() }) async {
        let started = ContinuousClock.now
        var stage = CallStartStage.microphone
        do {
            guard await requestMicrophone() else { throw CallFailure.micDenied }
            guard phase == .connecting else { return }
            if callKitID == nil {
                stage = .callKit
                let id = try await CallKitService.shared.startOutgoing()
                guard phase == .connecting else {
                    CallKitService.shared.end(id)
                    return
                }
                callKitID = id
            }
            stage = .api
            await store.ensureLookahead(now: .now)
            let response: CallStartResponse = try await store.api.send("POST", "/v1/calls", store.callStartInput(kind: kind))
            guard phase == .connecting else { return }
            callID = response.callId
            slotTools = CallSlotTools(context: response.slotContext)
            stage = .voice
            ElevenLabs.configure(.init(logLevel: .error, debugMode: false))
            LiveKitSDK.disableLogging()
            let conversation = try await ElevenLabs.startConversation(auth: .conversationToken(response.conversationToken),
                                                                      config: configuration(variables: response.variables, started: started))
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
            observe(conversation)
            if let callKitID { CallKitService.shared.reportConnected(callKitID) }
            phase = .talking
        } catch {
            guard phase == .connecting else { return }
            failStart(CallFailure.classify(error, at: stage), at: stage, since: started)
        }
    }

    private func failStart(_ reason: CallFailure, at stage: CallStartStage, since started: ContinuousClock.Instant) {
        let milliseconds = Int64(started.duration(to: .now) / .milliseconds(1))
        startFailure = StartFailure(reason: reason, stage: stage, elapsedMilliseconds: milliseconds)
        phase = .failed
        let kind = stage == .callKit ? reason.diagnosticCode : reason.kindCode
        let status = reason.httpStatus.map(String.init) ?? "-"
        let serverCode = reason.serverCode ?? "-"
        Self.logger.error("kind=\(kind, privacy: .public) http=\(status, privacy: .public) server_code=\(serverCode, privacy: .public) stage=\(stage.rawValue, privacy: .public) elapsed_ms=\(milliseconds, privacy: .public)")
        if let callKitID { CallKitService.shared.end(callKitID) }
    }

    private func configuration(variables: [String: String], started: ContinuousClock.Instant) -> ConversationConfig {
        ConversationConfig(
            conversationOverrides: .init(textOnly: false),
            dynamicVariables: variables,
            onDisconnect: { [weak self] _ in Task { @MainActor in await self?.voiceDisconnected(since: started) } },
            startupConfiguration: .init(agentReadyTimeout: 15),
            audioConfiguration: .init(recordingAlwaysPrepared: false),
            onAgentResponse: { [weak self] text, _ in Task { @MainActor in self?.append(text, fromAI: true) } },
            onUserTranscript: { [weak self] text, _ in Task { @MainActor in self?.append(text, fromAI: false) } })
    }

    private func voiceDisconnected(since started: ContinuousClock.Instant) async {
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

    private func observe(_ conversation: Conversation) {
        conversation.$agentState
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in self?.aiTalking = state == .speaking }
            .store(in: &subscriptions)
        conversation.$pendingToolCalls
            .receive(on: DispatchQueue.main)
            .sink { [weak self, weak conversation] calls in
                guard let self, let conversation else { return }
                for call in calls {
                    self.receiveTool(id: call.toolCallId, name: call.toolName, parameters: call.parametersData,
                                     expectsResponse: call.expectsResponse) { reply in
                        try await conversation.sendToolResult(for: call.toolCallId, result: reply.text, isError: reply.isError)
                    } complete: {
                        conversation.markToolCallCompleted(call.toolCallId)
                    }
                }
            }
            .store(in: &subscriptions)
    }

    /// backend の calls.ts（MAX_NOTED_ITEMS・題名・transcript の max）と同じ。
    static let notedLimit = 30
    static let notedTitleLimit = 200
    static let notedTimeLimit = 40
    static let transcriptLimit = 40_000

    func keepNote(_ item: NotedItem, group: ReviewGroup) -> Bool {
        let existing = noted.firstIndex { $0.group == item.group && $0.title == item.title }
        guard existing != nil || noted.count < Self.notedLimit else { return false }
        if group == .plan, let start = item.startAt {
            slotTools.reserve(start: start, rest: item.title == "休息")
        }
        if let existing {
            if let due = item.dueAt { noted[existing].dueAt = due }
            if noted[existing].startAt == nil { noted[existing].startAt = item.startAt }
            return true
        }
        noted.append(item)
        withAnimation(.easeOut(duration: 0.28)) { caught.append(group) }
        return true
    }

    private func append(_ text: String, fromAI: Bool) {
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
        try? AVAudioSession.sharedInstance().overrideOutputAudioPort(speakerOn ? .speaker : .none)
    }

    func hangUp() async {
        guard phase == .talking || phase == .connecting else { return }
        let wasTalking = phase == .talking
        phase = .wrappingUp
        subscriptions.removeAll()
        let conversationID = conversation?.conversationMetadata?.conversationId
        await conversation?.endConversation()
        conversation = nil
        CallKitService.shared.end(callKitID)
        guard wasTalking, let callID, !lines.isEmpty || !noted.isEmpty else {
            phase = lines.isEmpty ? .failed : .review
            return
        }
        let transcript = lines.map { "\($0.fromAI ? "キャラクター" : "本人"): \($0.text)" }.joined(separator: "\n")
        let record = TranscriptRecord(callId: callID.uuidString, at: .now, text: transcript, conversationId: conversationID, noted: noted)
        do {
            try store.database.save(record)
        } catch {
            Self.logger.error("transcript_save_failed")
        }
        unfinished = record
        await finish()
    }

    /// 通話の記録を送り、拾ったものを受け取る。失敗しても記録は端末に残り、同じ内容でやり直せる。
    func finish() async {
        guard let callID, let unfinished else { return }
        phase = .wrappingUp
        do {
            let input = CallFinishInput(conversationId: unfinished.conversationId, noted: noted,
                                        transcript: unfinished.text.clipped(toUTF16: Self.transcriptLimit))
            let finished = try await store.api.finishCall(callID, input: input, timeout: Self.finishTimeout)
            items = store.reviewItems(finished.items, for: finished.call.id == callID ? finished.call : nil)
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
        await store.refreshCalls()
        phase = .review
    }

    /// サーバーがまとめ終えたら、端末の文字起こしはもう要らない。字幕だけを残さずに消す。
    private func forgetTranscript(_ callID: UUID) {
        do {
            try store.database.removeTranscript(callId: callID)
        } catch {
            Self.logger.error("transcript_remove_failed")
        }
        unfinished = nil
    }

    func refreshPauseOption() {
        guard !isApplying, !selectionLocked, let index = items.firstIndex(where: { $0.pause != nil }),
              items[index].pause?.isCurrent(in: store) == false else { return }
        items[index].pause = nil
    }

    /// 項目がサーバーで変わっていたら読み直す。文字起こしが端末に残っていればまとめ直し、無ければ確かめていない項目を取り直す。
    private func reloadItems() async {
        guard unfinished == nil, let callID else { return await finish() }
        let pending = try? await store.api.pendingCalls()
        if let latest = pending?.calls.first(where: { $0.call.id == callID }) {
            items = store.reviewItems(latest.items, for: latest.call) + items.filter { $0.localBlock != nil }
        }
    }

    /// やり直さずに、端末に残した記録を消す。
    func discard() async {
        guard let callID else { return }
        do {
            try store.database.removeTranscript(callId: callID)
        } catch {
            Self.logger.error("transcript_remove_failed")
        }
        await store.refreshCalls()
    }

    /// 反映しないと決めた。全部を見送ったことをサーバーに伝える。届かなければ、通話の画面に確かめていない項目として残る。
    func skipAll() async {
        guard let callID, phase == .review, finishFailure == nil, !items.isEmpty,
              !isApplying, !selectionLocked, !hasApplied else { return }
        isApplying = true
        defer { isApplying = false }
        let sent = try? await store.api.applyCall(callID, accepting: [])
        if sent == nil { Self.logger.error("skip_failed") } else {
            hasApplied = true
            forgetTranscript(callID)
        }
        await store.refreshCalls()
    }

    func apply(fromWatch: Bool = false) async -> Bool {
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
                guard response.applied == selection.ids.count else {
                    applyFailure = "選んだ\(selection.ids.count)件のうち\(response.applied)件だけ反映されました"
                    return false
                }
                acceptedReview = (selection, response)
            } catch {
                if (error as? APIClient.Failure) == .server(status: 409, code: "conflict"),
                   items.contains(where: { $0.on && $0.isProgress }) {
                    for index in items.indices where items[index].isProgress { items[index].on = false }
                    applyFailure = "作業の状態が変わったため、進み具合の選択を外しました。ほかの項目を確認してください。"
                } else {
                    applyFailure = APIClient.Failure.note(for: error)
                    if (error as? APIClient.Failure) == .server(status: 409, code: "call_items_changed") {
                        await reloadItems()
                        for index in items.indices where items[index].isProgress { items[index].pause?.selected = false }
                    }
                }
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
        forgetTranscript(callID)
        if selection.ids.count == selection.rules.count, store.profile != nil { await store.refreshCalls() }
        else { await store.load() }
        if let pause = selection.pause, !Task.isCancelled, !store.schedulingStopped {
            if store.failed, pause.day == Timestamp.planDay(store.sources.now()) {
                applyFailure = "進み具合は反映しました。タスクを読み込めなかったため、休止はまだです。もう一度保存してください。"
                return false
            }
            if pause.isCurrent(in: store, afterApproval: true) {
                await store.pauseForToday(pause.taskID, paused: true, on: pause.day)
            }
        }
        if !fromWatch, let start = selection.latestPlannedStart, start > .now {
            await store.updateReminderAccess(.plannedTask)
        }
        hasApplied = true
        decomposeFailedCount = response.decomposeFailed?.count ?? 0
        return true
    }

    #if DEBUG
    convenience init(sampleLines: [CallLine], notes: [NotedItem], store: Store, talking: Bool = false, failure: String? = nil) {
        self.init(kind: .manual, store: store)
        callID = UUID()
        seconds = 185
        caught = [.task, .plan, .task, .memory]
        noted = notes
        lines = sampleLines
        aiTalking = talking
        finishFailure = failure
        phase = failure == nil ? .talking : .review
    }
    #endif
}
