import Foundation

struct CategoryDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var name: String
    var color: String
    var position: Int
}

struct TaskDTO: Codable, Equatable, Identifiable {
    struct Origin: Codable, Equatable {
        var kind: String?
        var label: String?
        var excerpt: String?
        var url: String?
    }

    struct Question: Codable, Equatable {
        var id: UUID?
        var question: String?
        var options: [String]?
        var position: Int?
    }

    struct LegacyPhase: Codable, Equatable {
        let id: UUID?
        let skipped: Bool?
    }

    var id: UUID
    var categoryId: UUID?
    var title: String
    var goal: String
    var dueAt: Date?
    /// 本人が決めた、始める時刻。
    var plannedAt: Date?
    var load: String
    var status: String
    var source: String
    var externalId: String?
    var origin: Origin?
    var createdAt: Date
    var completedAt: Date?
    var decomposeFailed: Bool?
    var fmTaskNodes: [TaskNode]?
    var fmTaskQuestions: [Question]?
    var fmTaskPhases: [LegacyPhase]?
    var kind: String?
    var quantity: Int?
    /// どの行動にも付いていない下準備。
    var preparation: Preparation?
    var brief: TaskBrief?
    /// 属するプロジェクトの呼び名。
    var project: String?
}

struct TasksResponse: Codable {
    var categories: [CategoryDTO]
    var tasks: [TaskDTO]
}

struct NewTaskInput: Codable {
    var title: String
    var categoryId: UUID?
    var dueAt: Date?
    var plannedAt: Date?
    var status = "open"
    var source = "manual"
    var goal: String?
    var externalId: String?
    var kind: String?
    var quantity: Int?
}

struct TaskPatch: Codable {
    var title: String?
    var categoryId: UUID?
    var dueAt: Date??
    var plannedAt: Date??
    var status: String?

    static func deadline(_ value: Date?) -> Self { TaskPatch(dueAt: .some(value)) }
    static func start(_ value: Date?) -> Self { TaskPatch(plannedAt: .some(value)) }
}

extension TaskPatch {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        title = try fields.decodeIfPresent(String.self, forKey: .title)
        categoryId = try fields.decodeIfPresent(UUID.self, forKey: .categoryId)
        if fields.contains(.dueAt) { dueAt = .some(try fields.decodeIfPresent(Date.self, forKey: .dueAt)) }
        if fields.contains(.plannedAt) { plannedAt = .some(try fields.decodeIfPresent(Date.self, forKey: .plannedAt)) }
        status = try fields.decodeIfPresent(String.self, forKey: .status)
    }
}
