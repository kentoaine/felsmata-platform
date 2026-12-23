import Foundation
import os

extension CallSession {
    @discardableResult
    func receiveTool(id: String, name: String, parameters: Data, expectsResponse: Bool, now: Date = .now,
                     send: @escaping (CallToolReply) async throws -> Void, complete: @escaping () -> Void) -> Task<Void, Never>? {
        guard answeredTools.insert(id).inserted else { return nil }
        let reply = handleTool(name: name, parameters: parameters, now: now)
        guard expectsResponse else {
            complete()
            return nil
        }
        return Task {
            do {
                try await send(reply)
            } catch {
                Self.logger.error("tool_result_send_failed")
                complete()
            }
        }
    }

    func handleTool(name: String, parameters: Data, now: Date = .now) -> CallToolReply {
        switch name {
        case "note_item":
            return recordNote(parameters)
        case "confirm_context":
            return confirm(parameters)
        case "check_slot", "find_slots":
            return slotTools.reply(name: name, parameters: parameters, now: now)
        default:
            return CallToolReply(text: "対応していない道具", isError: true)
        }
    }

    /// 続けて届いた返事は、1件ずつ順に送る。送れなかった物は確認待ちに残る。
    private func confirm(_ parameters: Data) -> CallToolReply {
        struct Answer: Decodable {
            var number: Int
            var correct: Bool
        }
        guard let answer = try? JSONDecoder().decode(Answer.self, from: parameters),
              interview.indices.contains(answer.number - 1) else { return CallToolReply(text: "番号か答えが正しくない", isError: true) }
        let item = interview[answer.number - 1]
        confirming = Task { [store, confirming] in
            await confirming?.value
            await store.reply(to: item, accept: answer.correct)
        }
        return CallToolReply(text: "受け取った")
    }

    private func recordNote(_ parameters: Data) -> CallToolReply {
        struct Note: Decodable {
            var group: String
            var title: String
            var due: String?
            var start: String?
        }
        guard let note = try? JSONDecoder().decode(Note.self, from: parameters),
              let group = ReviewGroup(wire: note.group) else { return CallToolReply(text: "メモの形式が正しくない", isError: true) }
        let title = note.title.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: Self.notedTitleLimit)
        let ignored = CallToolReply(text: "ignored", isError: true)
        let accepted = CallToolReply(text: "noted")
        guard !title.isEmpty else { return ignored }
        let time = { (text: String?) in
            text.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: Self.notedTimeLimit) }.flatMap { $0.isEmpty ? nil : $0 }
        }
        let isMemory = group == .memory
        let item = NotedItem(group: note.group, title: title, dueAt: isMemory ? nil : time(note.due), startAt: isMemory ? nil : time(note.start))
        return keepNote(item, group: group) ? accepted : ignored
    }
}
