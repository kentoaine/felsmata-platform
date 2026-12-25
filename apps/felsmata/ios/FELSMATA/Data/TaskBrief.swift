import CryptoKit
import Foundation

struct TaskBrief: Codable, Equatable {
    let statement: String
    let deliverable: String
    var assumptions: [String]

    init(statement: String, deliverable: String, assumptions: [String]) {
        self.statement = statement
        self.deliverable = deliverable
        self.assumptions = assumptions
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        statement = (try? fields.decode(String.self, forKey: .statement)) ?? ""
        deliverable = (try? fields.decode(String.self, forKey: .deliverable)) ?? ""
        let values = try? fields.decode([String].self, forKey: .assumptions)
        assumptions = values.flatMap { Self.valid($0) ? $0 : nil } ?? []
    }

    private static func valid(_ values: [String]) -> Bool {
        (1...3).contains(values.count) && values.allSatisfy {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.utf16.count <= 200
        }
    }

    func canRevise(with values: [String], retry: Bool) -> Bool {
        values.count == assumptions.count && Self.valid(values) && (retry || values != assumptions)
    }
}

extension ConfirmationQueue {
    struct BriefPrompt: Identifiable {
        let taskID: UUID
        let title: String
        let brief: TaskBrief
        let retry: Bool
        let id: Data

        init?(_ task: TaskItem) {
            guard !task.isDone, let brief = task.brief, !brief.assumptions.isEmpty,
                  let body = try? JSONEncoder().encode([task.id.uuidString, task.title] + brief.assumptions) else { return nil }
            taskID = task.id
            title = task.title
            self.brief = brief
            retry = task.decomposeFailed
            id = Data(SHA256.hash(data: body))
        }
    }
}

extension Store {
    func acceptBrief(_ prompt: ConfirmationQueue.BriefPrompt) {
        guard let current = task(prompt.taskID).flatMap(ConfirmationQueue.BriefPrompt.init),
              current.id == prompt.id else { return }
        replies.accept(prompt, openTasks: Set(tasks.filter { !$0.isDone }.map(\.id)))
    }

    func reviseBrief(_ prompt: ConfirmationQueue.BriefPrompt, assumptions: [String]) async throws {
        guard task(prompt.taskID)?.title == prompt.title else {
            throw APIClient.Failure.server(status: 409, code: "task_changed")
        }
        try await editTree(.revise(prompt.brief, assumptions: assumptions), in: prompt.taskID)
        guard let updated = task(prompt.taskID), !updated.decomposeFailed else {
            throw APIClient.Failure.server(status: 502, code: "decompose_failed")
        }
        if let next = ConfirmationQueue.BriefPrompt(updated), next.brief.assumptions == assumptions {
            acceptBrief(next)
        }
    }
}
