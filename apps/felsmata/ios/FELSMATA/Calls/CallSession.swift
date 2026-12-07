import AVFAudio
import Combine
import ElevenLabs
import LiveKit
import os
import SwiftUI

enum ReviewGroup: String, CaseIterable {
    case task = "タスク候補", plan = "計画の変更案", memory = "覚えておくこと"

    init?(wire: String) {
        switch wire {
        case "task": self = .task
        case "plan": self = .plan
        case "memory": self = .memory
        default: return nil
        }
    }

    var wire: String {
        switch self {
        case .task: "task"
        case .plan: "plan"
        case .memory: "memory"
        }
    }

    var symbol: String {
        switch self {
        case .task: "checkmark.square"
        case .plan: "arrow.left.arrow.right"
        case .memory: "lock"
        }
    }

    var color: Color {
        switch self {
        case .task: Theme.action
        case .plan: Theme.blue
        case .memory: Theme.lavender
        }
    }
}

struct ReviewItem: Identifiable, Equatable {
    let id: UUID
    let group: ReviewGroup
    let title: String
    let note: String
    var on = true

    init?(_ item: CallItemDTO, calendar: Calendar = .current) {
        guard let group = ReviewGroup(wire: item.itemGroup) else { return nil }
        id = item.id
        self.group = group
        title = item.title
        let due = item.detail.dueAt.flatMap(Timestamp.parse).map { date in
            let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: date)
            return String(format: "%d/%d %d:%02d", parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0)
        }
        switch group {
        case .task: note = [item.detail.minutes.map { "\($0)分" }, due, item.detail.category].compactMap { $0 }.joined(separator: "・")
        case .plan: note = due.map { "→ \($0)" } ?? ""
        case .memory: note = ""
        }
    }
}

struct CallLine: Identifiable, Equatable {
    let id = UUID()
    let fromAI: Bool
    let text: String
}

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

    @ObservationIgnored private let store: Store
    @ObservationIgnored private var callKitID: UUID?
    @ObservationIgnored private var callID: UUID?
    @ObservationIgnored private var conversation: Conversation?
    @ObservationIgnored private var disconnectedDuringStart = false
    @ObservationIgnored private var subscriptions = Set<AnyCancellable>()
    @ObservationIgnored private var noted: [NotedItem] = []
    @ObservationIgnored private var answeredTools = Set<String>()

    init(kind: CallKind, store: Store, callKitID: UUID? = nil) {
        self.kind = kind
        self.store = store
        self.callKitID = callKitID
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
            let day = store.dayInput()
            let query = [store.nowTask?.title, store.nextEvent?.title, "最近の気がかり 予定 睡眠"].compactMap { $0 }.joined(separator: " ")
            let response: CallStartResponse = try await store.api.send("POST", "/v1/calls", CallStartInput(
                kind: kind, now: day.now, events: day.events, sleep: day.sleep,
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

    /// 通話中にキャラクターが「これは拾った」と知らせてくる。画面に印を出し、終了後の確認に回す。
    func handleTool(name: String, parameters: Data) -> String {
        struct Note: Decodable {
            var group: String
            var title: String
        }
        guard name == "note_item", let note = try? JSONDecoder().decode(Note.self, from: parameters),
              let group = ReviewGroup(wire: note.group) else { return "unknown" }
        noted.append(NotedItem(group: note.group, title: String(note.title.prefix(200))))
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
        guard wasTalking, let callID, let conversationID else {
            phase = lines.isEmpty ? .failed : .review
            return
        }
        let transcript = lines.map { "\($0.fromAI ? "キャラクター" : "本人"): \($0.text)" }.joined(separator: "\n")
        try? store.database.saveTranscript(callId: callID, text: transcript)
        try? store.memory.remember(lines.filter { !$0.fromAI }.map(\.text).suffix(20))
        let finished: CallFinishResponse? = try? await store.api.send(
            "POST", "/v1/calls/\(callID.uuidString.lowercased())/finish",
            CallFinishInput(conversationId: conversationID, noted: noted, transcript: String(transcript.prefix(40_000))))
        items = finished?.items.compactMap { ReviewItem($0) } ?? []
        phase = .review
    }

    func apply() async {
        guard let callID else { return }
        let accepted = items.filter(\.on).map(\.id)
        try? await store.api.send("POST", "/v1/calls/\(callID.uuidString.lowercased())/apply", ["acceptedIds": accepted])
        try? store.memory.remember(items.filter { $0.on && $0.group == .memory }.map(\.title))
        await store.load()
    }
}
