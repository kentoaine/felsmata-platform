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
    private static let logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "call")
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
    /// 通話のまとめに失敗した理由。nil でなければ確認画面に出し、やり直せるようにする。
    private(set) var finishFailure: String?
    private(set) var degradedNote: String?
    private(set) var applyFailure: String?
    private(set) var isApplying = false
    private(set) var decomposeFailedCount = 0
    private var hasApplied = false
    private(set) var noted: [NotedItem] = []
    private(set) var callID: UUID?

    @ObservationIgnored private let store: Store
    @ObservationIgnored private var callKitID: UUID?
    @ObservationIgnored private var conversation: Conversation?
    @ObservationIgnored private var disconnectedDuringStart = false
    @ObservationIgnored private var subscriptions = Set<AnyCancellable>()
    @ObservationIgnored private var unfinished: TranscriptRecord?
    @ObservationIgnored private var answeredTools = Set<String>()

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
        items = pending.items.compactMap { ReviewItem($0) }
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
            let day = store.dayInput()
            let query = [store.nowTask?.title, store.nextEvent?.title, "最近の気がかり 予定 睡眠"].compactMap { $0 }.joined(separator: " ")
            let response: CallStartResponse = try await store.api.send("POST", "/v1/calls", CallStartInput(
                kind: kind, day: day,
                localMemories: (try? store.memory.search(query)) ?? []))
            guard phase == .connecting else { return }
            callID = response.callId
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
                for call in calls where self.answeredTools.insert(call.toolCallId).inserted {
                    let reply = self.handleTool(name: call.toolName, parameters: call.parametersData)
                    Task { try? await conversation.sendToolResult(for: call.toolCallId, result: reply, isError: false) }
                }
            }
            .store(in: &subscriptions)
    }

    /// backend の calls.ts（MAX_NOTED_ITEMS・題名・transcript の max）と同じ。
    static let notedLimit = 30
    static let notedTitleLimit = 200
    static let notedTimeLimit = 40
    static let transcriptLimit = 40_000

    /// 通話中にキャラクターが「これは拾った」と知らせてくる。画面に印を出し、終了後の確認に回す。
    func handleTool(name: String, parameters: Data) -> String {
        struct Note: Decodable {
            var group: String
            var title: String
            var due: String?
            var start: String?
        }
        guard name == "note_item", let note = try? JSONDecoder().decode(Note.self, from: parameters),
              let group = ReviewGroup(wire: note.group) else { return "unknown" }
        let title = note.title.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: Self.notedTitleLimit)
        guard !title.isEmpty else { return "ignored" }
        guard !noted.contains(where: { $0.group == note.group && $0.title == title }) else { return "noted" }
        guard noted.count < Self.notedLimit else { return "ignored" }
        let time = { (text: String?) in
            text.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: Self.notedTimeLimit) }.flatMap { $0.isEmpty ? nil : $0 }
        }
        let isMemory = group == .memory
        noted.append(NotedItem(group: note.group, title: title,
                               dueAt: isMemory ? nil : time(note.due), startAt: isMemory ? nil : time(note.start)))
        withAnimation(.easeOut(duration: 0.28)) { caught.append(group) }
        return "noted"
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
            let finished: CallFinishResponse = try await store.api.send(
                "POST", "/v1/calls/\(callID.uuidString)/finish",
                CallFinishInput(conversationId: unfinished.conversationId, noted: noted, transcript: unfinished.text.clipped(toUTF16: Self.transcriptLimit)),
                timeout: Self.finishTimeout)
            items = finished.items.compactMap { ReviewItem($0) }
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

    /// 項目がサーバーで変わっていたら読み直す。文字起こしが端末に残っていればまとめ直し、無ければ確かめていない項目を取り直す。
    private func reloadItems() async {
        guard unfinished == nil, let callID else { return await finish() }
        let pending: PendingReviewsResponse? = try? await store.api.get("/v1/calls/pending")
        items = pending?.calls.first { $0.call.id == callID }?.items.compactMap { ReviewItem($0) } ?? items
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
        guard let callID, phase == .review, finishFailure == nil, !items.isEmpty else { return }
        struct Response: Decodable { let applied: Int }
        let sent: Response? = try? await store.api.send("POST", "/v1/calls/\(callID.uuidString)/apply",
                                                         ["acceptedIds": [String]()])
        if sent == nil { Self.logger.error("skip_failed") } else { forgetTranscript(callID) }
        await store.refreshCalls()
    }

    func apply() async -> Bool {
        struct Response: Decodable {
            let applied: Int
            let decomposeFailed: [String]?
        }
        guard let callID, phase == .review, finishFailure == nil, !isApplying, !hasApplied else { return false }
        isApplying = true
        defer { isApplying = false }
        applyFailure = nil
        let selected = items.filter(\.on)
        let ids = selected.map { $0.id.uuidString }
        let response: Response
        do {
            response = try await store.api.send("POST", "/v1/calls/\(callID.uuidString)/apply", ["acceptedIds": ids],
                                                timeout: Self.finishTimeout)
            guard response.applied == selected.count else {
                applyFailure = "選んだ\(selected.count)件のうち\(response.applied)件だけ反映されました"
                return false
            }
        } catch {
            applyFailure = APIClient.Failure.note(for: error)
            if (error as? APIClient.Failure) == .server(status: 409, code: "call_items_changed") { await reloadItems() }
            return false
        }
        forgetTranscript(callID)
        do {
            try store.memory.remember(selected.filter { $0.group == .memory && !$0.isWorkStyle }.map(\.title))
        } catch {
            Self.logger.error("memory_index_failed")
        }
        await store.load()
        hasApplied = true
        decomposeFailedCount = response.decomposeFailed?.count ?? 0
        return true
    }
}

#if DEBUG
extension CallSession {
    /// 起動引数 `-sampleCall <場面>` で、通話をつながずに画面だけを出す。場面は short / long / longest / unsaved。
    static func sample(_ scene: String, store: Store) -> CallSession {
        let session = CallSession(kind: .manual, store: store)
        session.callID = UUID()
        session.seconds = 185
        session.caught = [.task, .plan, .task, .memory]
        session.noted = [
            NotedItem(group: "task", title: "水理学の課題を解く（問題二つ）"),
            NotedItem(group: "plan", title: "十八時から二十五分、水理学の課題"),
            NotedItem(group: "memory", title: "夜は十八時以降に二十五分単位で課題を入れるのが合っている"),
        ]
        let long = "わかった、整理するね。今日やるのは水理学の課題、トータルヘルスマネジメント、SDGs研究演習の三つで、木曜までに英語プレゼンのスライド、"
            + "土曜までに京都ミトのコラボのスライド、来週日曜までに実験レポートとその発表スライドだね。まず水理学の課題、何ができたら終わり？"
        switch scene {
        case "long":
            session.lines = [CallLine(fromAI: false, text: "今日やるべきことをまとめたい"), CallLine(fromAI: true, text: long)]
            session.aiTalking = true
            session.phase = .talking
        case "longest":
            session.lines = [CallLine(fromAI: false, text: "今日やるべきことをまとめたい"), CallLine(fromAI: true, text: long + long + long)]
            session.aiTalking = true
            session.phase = .talking
        case "unsaved":
            session.finishFailure = APIClient.Failure.note(for: APIClient.Failure.server(status: 502, code: "model_error"))
            session.phase = .review
        default:
            session.lines = [CallLine(fromAI: true, text: "テストさん、どないしたん？"), CallLine(fromAI: false, text: "一旦タスクを整理したい")]
            session.phase = .talking
        }
        return session
    }
}
#endif
