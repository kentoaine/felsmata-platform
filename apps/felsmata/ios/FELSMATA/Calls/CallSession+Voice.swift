import Combine
import ElevenLabs
import Foundation

extension CallSession {
    struct StartFailure {
        let reason: CallFailure
        let stage: CallStartStage
        let elapsedMilliseconds: Int64
    }

    func configuration(response: CallStartResponse, started: ContinuousClock.Instant) -> ConversationConfig {
        ConversationConfig(
            conversationOverrides: .init(textOnly: false),
            customLlmExtraBody: response.callBrainToken.map { ["call_token": $0] },
            dynamicVariables: response.voiceVariables,
            onDisconnect: { [weak self] _ in Task { @MainActor in await self?.voiceDisconnected(since: started) } },
            startupConfiguration: .init(agentReadyTimeout: 15),
            audioConfiguration: .init(recordingAlwaysPrepared: false),
            onAgentResponse: { [weak self] text, _ in Task { @MainActor in self?.append(text, fromAI: true) } },
            onUserTranscript: { [weak self] text, _ in Task { @MainActor in self?.append(text, fromAI: false) } })
    }

    func observe(_ conversation: Conversation, speaking: @escaping (Bool) -> Void) -> Set<AnyCancellable> {
        var subscriptions = Set<AnyCancellable>()
        conversation.$agentState
            .receive(on: DispatchQueue.main)
            .sink { state in speaking(state == .speaking) }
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
        return subscriptions
    }
}
