import Foundation

struct TaskQuestion: Identifiable, Equatable {
    enum Answer: Equatable {
        case option(Int)
        case dismiss
    }

    let id: UUID
    let text: String
    let options: [String]

    static func pending(_ rows: [TaskDTO.Question]?) -> [Self] {
        var questions: [Self] = []
        for row in (rows ?? []).sorted(by: { ($0.position ?? .max) < ($1.position ?? .max) }) {
            guard let id = row.id, !questions.contains(where: { $0.id == id }),
                  let text = row.question?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
                  let options = row.options?.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }),
                  (2...4).contains(options.count), !options.contains(""), Set(options).count == options.count else { continue }
            questions.append(Self(id: id, text: text, options: options))
            if questions.count == 2 { break }
        }
        return questions
    }
}

enum ActionCheckpoint: Int, CaseIterable {
    case none = 0, started = 25, halfway = 50, finishing = 75

    var title: String {
        switch self {
        case .none: "未着手に戻す"
        case .started: "少し進んだ"
        case .halfway: "半分できた"
        case .finishing: "あと少し"
        }
    }
}

struct TaskNode: Codable, Identifiable, Equatable {
    let id: UUID
    var parentId: UUID?
    var title: String
    var doneCriteria: String?
    var isAction: Bool
    var position: Int
    var doneAt: Date? {
        didSet { completedWithoutDate = false }
    }
    var origin: String?
    var archivedAt: Date?
    var minutes: Int?
    var splittable: Bool?
    var skippable: Bool?
    var needs: [String]?
    var aiAssist: String?
    var preparation: Preparation?
    var prepRequested: Bool?
    var prepStatus: String?
    var progressPercent: Int?

    var completedWithoutDate = false
    var isSkippedPhase = false
    var done: Bool { doneAt != nil || completedWithoutDate }
    var canReceivePreparation: Bool { isAction && !done && archivedAt == nil && preparation == nil }
    var awaitingPreparation: Bool { canReceivePreparation && prepRequested == true }
    var preparationStatus: String? {
        switch prepStatus {
        case "requested" where !done: "下準備・依頼中"
        case "received" where !done: "下準備・AIに届いた"
        case "returned": "下準備・結果が戻った"
        default: nil
        }
    }
    func showsPreparation(taskDone: Bool, hasGeneral: Bool) -> Bool {
        guard isAction else { return false }
        if taskDone || done { return prepStatus == "returned" }
        return preparationStatus != nil || awaitingPreparation || preparation != nil || hasGeneral
    }
    var checkpoint: ActionCheckpoint? {
        guard isAction, !done, let progressPercent else { return nil }
        return ActionCheckpoint(rawValue: progressPercent)
    }
    var inProgress: Bool { (checkpoint ?? .none) != .none }
    var progressText: String? { inProgress ? checkpoint?.title : nil }

    private enum CodingKeys: String, CodingKey {
        case id, parentId, title, doneCriteria, isAction, position, doneAt, origin, archivedAt, minutes, splittable
        case skippable, needs, aiAssist, preparation, prepRequested, prepStatus, progressPercent
    }

    static func precedes(_ lhs: Self, _ rhs: Self) -> Bool {
        lhs.position == rhs.position ? lhs.id.uuidString < rhs.id.uuidString : lhs.position < rhs.position
    }
}

/// 先に用意された要約と資料。
struct Preparation: Codable, Equatable {
    let summary: String
    let links: [URL]
    let session: WorkSession?

    init(summary: String, links: [URL] = [], session: WorkSession? = nil) {
        self.summary = summary
        self.links = links
        self.session = session
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        summary = try fields.decodeIfPresent(String.self, forKey: .summary) ?? ""
        links = ((try? fields.decodeIfPresent([String].self, forKey: .links)) ?? []).compactMap(URL.secureWebPage)
        session = try? fields.decodeIfPresent(WorkSession.self, forKey: .session)
    }
}

struct ActionProgress: Equatable {
    var done = 0
    var total = 0

    var fraction: Double { total > 0 ? Double(done) / Double(total) : 0 }
    var label: String { "\(done)/\(total)" }
    var spoken: String { "行動\(total)個のうち\(done)個完了" }

    mutating func add(_ progress: Self) {
        done += progress.done
        total += progress.total
    }
}

struct TaskTree: Equatable {
    struct Row: Identifiable, Equatable {
        let node: TaskNode
        let ancestors: [UUID]
        var progress: ActionProgress
        var id: UUID { node.id }
        var depth: Int { ancestors.count + 1 }
    }

    static let maximumDepth = 4
    static let maximumNodes = 60
    static let maximumActions = 40

    let nodes: [TaskNode]
    let rows: [Row]
    let unfinishedGoals: [TaskNode]
    let actions: [TaskNode]
    let progress: ActionProgress
    private let depths: [UUID: Int]
    private let visibleSiblings: [UUID?: [UUID]]
    private let siblingIndex: [UUID: Int]

    init(_ nodes: [TaskNode]) {
        let children = Dictionary(grouping: nodes.filter { $0.archivedAt == nil }.sorted(by: TaskNode.precedes), by: \.parentId)
        var depths: [UUID: Int] = [:]
        var rows: [Row] = []
        var unfinishedGoals: [TaskNode] = []
        func visit(_ ancestors: [UUID]) -> ActionProgress {
            var result = ActionProgress()
            for node in children[ancestors.last, default: []] where depths[node.id] == nil {
                let index = rows.count
                rows.append(Row(node: node, ancestors: ancestors, progress: ActionProgress()))
                depths[node.id] = rows[index].depth
                let count = node.isAction
                    ? ActionProgress(done: node.done ? 1 : 0, total: 1)
                    : visit(ancestors + [node.id])
                if count.total == 0 {
                    rows.removeLast()
                    if children[node.id] == nil && !node.isSkippedPhase { unfinishedGoals.append(node) }
                } else {
                    rows[index].progress = count
                    result.add(count)
                }
            }
            return result
        }
        progress = visit([])
        self.nodes = nodes
        self.rows = rows
        self.unfinishedGoals = unfinishedGoals
        self.depths = depths
        actions = rows.compactMap { $0.node.isAction ? $0.node : nil }
        visibleSiblings = Dictionary(grouping: rows, by: { $0.node.parentId }).mapValues { $0.map(\.id) }
        var indices: [UUID: Int] = [:]
        for siblings in children.values {
            for (index, node) in siblings.enumerated() { indices[node.id] = index }
        }
        siblingIndex = indices
    }

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.nodes == rhs.nodes }

    func depth(of id: UUID) -> Int? { depths[id] }

    func canAddAction(atParentDepth depth: Int) -> Bool {
        depth < Self.maximumDepth && actions.count < Self.maximumActions
            && nodes.filter { $0.archivedAt == nil }.count < Self.maximumNodes
    }

    func hasPendingAction(excluding id: UUID) -> Bool {
        actions.contains { $0.id != id && !$0.done }
    }

    func expandedGoals(for actionID: UUID?) -> Set<UUID> {
        guard let actionID, let row = rows.first(where: { $0.id == actionID && $0.node.isAction }) else { return [] }
        return Set(row.ancestors)
    }

    func branch(through goalID: UUID) -> Set<UUID> {
        guard let row = rows.first(where: { $0.id == goalID && !$0.node.isAction }) else { return [] }
        return Set(row.ancestors + [goalID])
    }

    func visibleRows(expanded: Set<UUID>) -> [Row] {
        rows.filter { $0.ancestors.allSatisfy(expanded.contains) }
    }

    // API の position は非表示の兄弟を含む、移動後の 0 始まりの添字。
    func destination(for node: TaskNode, offset: Int) -> Int? {
        guard offset == -1 || offset == 1, let siblings = visibleSiblings[node.parentId],
              let index = siblings.firstIndex(of: node.id), siblings.indices.contains(index + offset) else { return nil }
        return siblingIndex[siblings[index + offset]]
    }
}

struct PlannedAction: Codable, Equatable {
    var taskId: UUID
    var nodeId: UUID
    var title: String
    var start: Double

    var target: FocusTarget { FocusTarget(taskID: taskId, nodeID: nodeId) }
}

extension DayPlanDTO {
    func remainingToday(in tasks: [TaskItem]) -> Int? {
        guard let actionCount else { return nil }
        let stale = blocks.filter { block in
            guard block.kind == "focus", let taskID = block.taskId, let nodeID = block.stepId else { return false }
            return tasks.first { $0.id == taskID }?.pendingAction(nodeID) == nil
        }
        return max(0, actionCount - stale.count)
    }
}
