import Foundation
import os

extension CallSession {
    /// backend の calls.ts（MAX_NOTED_ITEMS・題名・transcript の max）と同じ。
    static let notedLimit = 30
    static let notedTitleLimit = 200
    static let notedTimeLimit = 40
    static let transcriptLimit = 40_000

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
        case "check_slot", "find_slots":
            return slotTools.reply(name: name, parameters: parameters, now: now)
        default:
            return CallToolReply(text: "対応していない道具", isError: true)
        }
    }

    private func recordNote(_ parameters: Data) -> CallToolReply {
        struct Note: Decodable {
            var group: String
            var title: String
            var due: String?
            var start: String?
            var candidateId: UUID?
        }
        guard let note = try? JSONDecoder().decode(Note.self, from: parameters),
              let group = ReviewGroup(wire: note.group) else { return CallToolReply(text: "メモの形式が正しくない", isError: true) }
        let title = note.title.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: Self.notedTitleLimit)
        let ignored = CallToolReply(text: "ignored", isError: true)
        let accepted = CallToolReply(text: "noted")
        guard !title.isEmpty else { return ignored }
        if let id = note.candidateId {
            guard group == .plan else { return ignored }
            let item = NotedItem(group: note.group, title: title, candidateId: id)
            return keepNote(item, group: group) ? accepted : ignored
        }
        let time = { (text: String?) in
            text.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: Self.notedTimeLimit) }.flatMap { $0.isEmpty ? nil : $0 }
        }
        let isMemory = group == .memory
        let item = NotedItem(group: note.group, title: title, dueAt: isMemory ? nil : time(note.due), startAt: isMemory ? nil : time(note.start))
        return keepNote(item, group: group) ? accepted : ignored
    }
}
