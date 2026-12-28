#if DEBUG
import Foundation

struct SampleTasks {
    static let kinds = TaskKindsResponse(kinds: [
        TaskKindDTO(kind: "report", label: "文章レポート", unit: "字", defaultQuantity: 2000, maxQuantity: 20000,
                    phases: [.init(key: "theme", name: "課題とテーマを確認する", todo: "", skippable: true)]),
        TaskKindDTO(kind: "lab_report", label: "実験レポート", unit: "ページ", defaultQuantity: 8, maxQuantity: 30,
                    phases: [.init(key: "requirements", name: "要項と課題を確認する", todo: "", skippable: true)]),
        TaskKindDTO(kind: "problemset", label: "問題を解く課題", unit: "問", defaultQuantity: 8, maxQuantity: 100,
                    phases: [.init(key: "scope", name: "範囲を見返す", todo: "", skippable: true)]),
        TaskKindDTO(kind: "coursework", label: "授業課題", unit: "件", defaultQuantity: 1, maxQuantity: 30,
                    phases: [
                        .init(key: "requirements", name: "課題の指示と回答欄を確かめる", todo: "", skippable: true),
                        .init(key: "answer", name: "課題の回答を書く", todo: "", skippable: false),
                        .init(key: "submit", name: "課題を送り、提出済みの表示を確かめる", todo: "", skippable: true),
                    ]),
        TaskKindDTO(kind: "exam", label: "試験勉強", unit: "講義1回分", defaultQuantity: 15, maxQuantity: 30,
                    phases: [.init(key: "scope", name: "範囲を確認して計画する", todo: "", skippable: false)]),
        TaskKindDTO(kind: "literature", label: "文献読み", unit: "本", defaultQuantity: 5, maxQuantity: 20,
                    phases: [.init(key: "search", name: "候補を探して絞る", todo: "", skippable: true)]),
        TaskKindDTO(kind: "slides", label: "スライド作成", unit: "枚", defaultQuantity: 20, maxQuantity: 100,
                    phases: [.init(key: "outline", name: "構成を決める", todo: "", skippable: false)]),
        TaskKindDTO(kind: "rehearsal", label: "発表練習", unit: "分", defaultQuantity: 15, maxQuantity: 120,
                    phases: [.init(key: "flow", name: "話す流れを整える", todo: "", skippable: true)]),
        TaskKindDTO(kind: "seminar", label: "ゼミ資料（論文紹介）", unit: "枚", defaultQuantity: 15, maxQuantity: 60,
                    phases: [.init(key: "pick", name: "論文と発表の条件を確かめる", todo: "", skippable: true)]),
        TaskKindDTO(kind: "progress", label: "進捗報告資料", unit: "枚", defaultQuantity: 8, maxQuantity: 40,
                    phases: [.init(key: "diff", name: "前回からの差分を整理する", todo: "", skippable: false)]),
        TaskKindDTO(kind: "meeting", label: "発表・会議の準備", unit: "分", defaultQuantity: 10, maxQuantity: 120,
                    phases: [.init(key: "outline", name: "構成を決める", todo: "", skippable: false)]),
        TaskKindDTO(kind: "youtube", label: "YouTube動画の編集", unit: "本", defaultQuantity: 1, maxQuantity: 5,
                    phases: [
                        .init(key: "brief", name: "支給素材と編集指示を照らし合わせる", todo: "", skippable: false),
                        .init(key: "cut", name: "カット編集をする", todo: "", skippable: false),
                        .init(key: "revise", name: "修正して納品する", todo: "", skippable: true),
                    ]),
        TaskKindDTO(kind: "reel", label: "リール動画の編集", unit: "本", defaultQuantity: 1, maxQuantity: 20,
                    phases: [
                        .init(key: "brief", name: "支給素材を縦画面で確かめる", todo: "", skippable: false),
                        .init(key: "cut", name: "縦型でカットを組む", todo: "", skippable: false),
                        .init(key: "revise", name: "修正して納品する", todo: "", skippable: true),
                    ]),
        TaskKindDTO(kind: "social_post", label: "SNS投稿", unit: "件", defaultQuantity: 1, maxQuantity: 30,
                    phases: [
                        .init(key: "draft", name: "投稿文と素材を確認して下書きを整える", todo: "", skippable: false),
                        .init(key: "preview", name: "プレビューで投稿の表示を確かめる", todo: "", skippable: true),
                        .init(key: "publish", name: "自分で投稿または予約し、結果を確かめる", todo: "", skippable: true),
                    ]),
        TaskKindDTO(kind: "proposal", label: "企画書・申請書", unit: "ページ", defaultQuantity: 3, maxQuantity: 30,
                    phases: [.init(key: "goal", name: "狙いと条件を確認する", todo: "", skippable: false)]),
        TaskKindDTO(kind: "admin", label: "事務・連絡", unit: "件", defaultQuantity: 5, maxQuantity: 100,
                    phases: [.init(key: "list", name: "洗い出して優先づける", todo: "", skippable: true)]),
        TaskKindDTO(kind: "coordination", label: "日程・連絡の調整", unit: "相手", defaultQuantity: 3, maxQuantity: 30,
                    phases: [.init(key: "organize", name: "目的と候補を整理する", todo: "", skippable: false)]),
    ])

    private(set) var rows: [TaskDTO]
    private var unfinished: [UUID: Set<UUID>] = [:]
    private let now: Date

    init(now: Date, categories: [CategoryDTO], scene: SampleScene? = nil) {
        self.now = now
        let day = Timestamp.planCalendar.startOfDay(for: now)
        func task(_ title: String, goal: String, due: Int, category: Int, source: String = "manual", nodes: [TaskNode] = []) -> TaskDTO {
            TaskDTO(id: UUID(), categoryId: categories[category].id, title: title, goal: goal,
                    dueAt: day.addingTimeInterval(TimeInterval(due * 86_400 + 86_340)),
                    load: "normal", status: source == "manual" ? "open" : "inbox", source: source,
                    createdAt: now, fmTaskNodes: nodes)
        }
        let outlines = UUID(), slides = UUID(), content = UUID(), skipped = UUID()
        rows = [
            task("発表資料の作成", goal: "発表用の資料を共有できる。", due: 1, category: 0, nodes: [
                TaskNode(id: outlines, title: "構成", doneCriteria: "伝えたいことが見出しになっている。", isAction: false, position: 0),
                TaskNode(id: UUID(), parentId: outlines, title: "発表の目的を書き出す", isAction: true, position: 0, doneAt: now),
                TaskNode(id: UUID(), parentId: outlines, title: "スライドの見出しを3つ書く", isAction: true, position: 1),
                TaskNode(id: skipped, title: "省略した工程", doneCriteria: "確認済み。", isAction: false, position: 1, origin: "ai"),
                TaskNode(id: slides, title: "資料", doneCriteria: "全ページに本文が入っている。", isAction: false, position: 2),
                TaskNode(id: content, parentId: slides, title: "本文", doneCriteria: "要点が読める。", isAction: false, position: 0, origin: "ai"),
                TaskNode(id: UUID(), parentId: content, title: "各ページに要点を書き込む", isAction: true, position: 0),
                TaskNode(id: UUID(), parentId: slides, title: "全体を読み返す", isAction: true, position: 1),
            ]),
            task("実験レポート", goal: "提出用のファイルができている。", due: 2, category: 1,
                 nodes: ["データを表にする", "考察を書く", "体裁を整える"].enumerated().map {
                     TaskNode(id: UUID(), title: $1, isAction: true, position: $0)
                 }),
            task("メールの返信", goal: "返信を送信した。", due: 0, category: 2,
                 nodes: [TaskNode(id: UUID(), title: "返信を送る", isAction: true, position: 0)]),
            task("研究室の資料を確認する", goal: "", due: 0, category: 1, source: "mcp"),
            task("ミーティングの日程を返信する", goal: "", due: 0, category: 2, source: "watch"),
        ]
        rows[0].plannedAt = now
        rows[0].fmTaskPhases = [.init(id: skipped, skipped: true)]
        rows[1].fmTaskQuestions = [
            .init(id: UUID(), question: "照合するのは？", options: ["実験ノート", "測定表", "両方"], position: 0),
            .init(id: UUID(), question: "添えるのは？", options: ["図", "写真"], position: 1),
        ]
        rows[3].origin = .init(kind: "mail", label: "資料の案内", excerpt: "抜粋の表示例", url: "https://example.com/")
        scene?.arrange(&rows, now: now)
        for index in rows.indices {
            rows[index].fmTaskNodes = rows[index].fmTaskNodes?.map {
                var node = $0
                node.progressPercent = 0
                return node
            }
        }
    }

    mutating func create(_ input: NewTaskInput, project: String? = nil) -> TaskDTO {
        var row = TaskDTO(id: UUID(), categoryId: input.categoryId, title: input.title, goal: input.goal ?? "", dueAt: input.dueAt,
                          plannedAt: input.plannedAt, load: "normal", status: input.status, source: input.source,
                          createdAt: now, fmTaskNodes: [], kind: input.kind, quantity: input.quantity, project: project)
        if row.status == "open" { Self.decompose(&row) }
        rows.append(row)
        return row
    }

    static func decompose(_ task: inout TaskDTO) {
        task.decomposeFailed = false
        if task.goal.isEmpty { task.goal = task.title }
        if TaskTree(task.fmTaskNodes ?? []).actions.isEmpty {
            task.fmTaskNodes = [TaskNode(id: UUID(), title: task.title, isAction: true, position: 0, origin: "ai", progressPercent: 0)]
        }
    }

    mutating func update(at index: Int, patch: TaskPatch) {
        var task = rows[index]
        task.title = patch.title ?? task.title
        task.categoryId = patch.categoryId ?? task.categoryId
        if let dueAt = patch.dueAt { task.dueAt = dueAt }
        if let plannedAt = patch.plannedAt { task.plannedAt = plannedAt }
        if let status = patch.status, status != task.status {
            if task.status == "inbox", status == "open" { Self.decompose(&task) }
            var nodes = task.fmTaskNodes ?? []
            if status == "done" {
                unfinished[task.id] = Set(nodes.filter { $0.isAction && !$0.done }.map(\.id))
            }
            for i in nodes.indices where unfinished[task.id]?.contains(nodes[i].id) == true {
                nodes[i].doneAt = status == "done" ? now : nil
            }
            if status != "done" { unfinished[task.id] = nil }
            task.fmTaskNodes = nodes
            task.status = status
            task.completedAt = status == "done" ? now : nil
        }
        rows[index] = task
    }

    /// 通話の確認で選んだ項目を反映する。
    mutating func approve(_ detail: CallItemDetail) {
        guard let task = detail.taskId, let index = rows.firstIndex(where: { $0.id == task }) else { return }
        if detail.intake == .drop { return remove(at: index) }
        if detail.intake == .adopt {
            update(at: index, patch: TaskPatch(status: "open"))
            rows[index].project = detail.project ?? rows[index].project
        }
        if detail.noDeadline == true { update(at: index, patch: .deadline(nil)) }
        if let start = detail.startAt.flatMap(Timestamp.parse) { update(at: index, patch: .start(start)) }
        if let outline = detail.outline { decompose(at: index, assumptions: outline.steps) }
    }

    mutating func remove(at index: Int) {
        unfinished[rows.remove(at: index).id] = nil
    }

    mutating func decompose(at index: Int, assumptions: [String]? = nil) {
        Self.decompose(&rows[index])
        guard let assumptions, let first = assumptions.first else { return }
        rows[index].brief?.assumptions = assumptions
        if let action = rows[index].fmTaskNodes?.firstIndex(where: { $0.isAction && !$0.done && $0.origin != "user" }) {
            rows[index].fmTaskNodes?[action].title = "「\(first)」に合わせて構成を決める"
        }
    }

    mutating func answer(_ id: UUID, at index: Int, option: Int?, dismiss: Bool?) throws {
        var task = rows[index]
        guard let question = task.fmTaskQuestions?.first(where: { $0.id == id }) else {
            throw APIClient.Failure.server(status: 404, code: "question_not_found")
        }
        if let option, dismiss == nil {
            guard task.status == "open" else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
            guard let options = question.options, options.indices.contains(option) else {
                throw APIClient.Failure.server(status: 422, code: "invalid_option")
            }
            let title = options[option] + (question.position == 0 ? "と照合する" : "を添える")
            var nodes = task.fmTaskNodes ?? []
            nodes.append(TaskNode(id: UUID(), title: title, isAction: true, position: nodes.count, origin: "ai", progressPercent: 0))
            task.fmTaskNodes = nodes
        } else if option != nil || dismiss != true {
            throw APIClient.Failure.server(status: 400, code: "invalid_input")
        }
        task.fmTaskQuestions?.removeAll { $0.id == id }
        rows[index] = task
    }

    private static func siblingKey(_ title: String) -> String {
        title.precomposedStringWithCompatibilityMapping.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }

    private static func checkedTitle(_ title: String, in nodes: [TaskNode], parent: UUID?, except: UUID? = nil) throws -> String {
        guard let name = TaskField.title.validated(title) else {
            throw APIClient.Failure.server(status: 400, code: "invalid_input")
        }
        let key = siblingKey(name)
        if nodes.contains(where: { $0.id != except && $0.parentId == parent && siblingKey($0.title) == key }) {
            throw APIClient.Failure.server(status: 409, code: "duplicate_node")
        }
        return name
    }

    mutating func add(_ input: NewTaskNode, at index: Int) throws {
        var nodes = rows[index].fmTaskNodes ?? []
        let tree = TaskTree(nodes)
        var depth = 0
        if let id = input.parentId {
            guard let parent = nodes.first(where: { $0.id == id }), let parentDepth = tree.depth(of: id) else {
                throw APIClient.Failure.server(status: 404, code: "node_not_found")
            }
            guard !parent.isAction else { throw APIClient.Failure.server(status: 422, code: "invalid_parent") }
            depth = parentDepth
        }
        guard tree.canAddAction(atParentDepth: depth) else {
            throw APIClient.Failure.server(status: 422, code: "tree_limit")
        }
        let name = try Self.checkedTitle(input.title, in: nodes, parent: input.parentId)
        let last = nodes.filter { $0.parentId == input.parentId }.map(\.position).max() ?? -1
        nodes.append(TaskNode(id: UUID(), parentId: input.parentId, title: name, isAction: true, position: last + 1,
                              origin: "user", progressPercent: 0))
        rows[index].fmTaskNodes = nodes
    }

    mutating func changeNode(_ id: UUID, patch: TaskNodePatch?) throws -> TaskDTO? {
        guard let index = rows.firstIndex(where: { $0.fmTaskNodes?.contains { $0.id == id } == true }),
              var nodes = rows[index].fmTaskNodes, let i = nodes.firstIndex(where: { $0.id == id }) else { return nil }
        guard rows[index].status != "inbox" else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
        let edit = patch.map { TaskTreeEdit.edit(id, $0) } ?? .delete(id)
        try edit.validate(in: TaskTree(nodes), isDone: rows[index].status == "done")
        if let patch {
            if !nodes[i].isAction && patch.done != nil {
                throw APIClient.Failure.server(status: 422, code: "invalid_node_change")
            }
            let original = nodes[i]
            if let progress = patch.progressPercent { nodes[i].progressPercent = progress }
            if let title = patch.title {
                nodes[i].title = try Self.checkedTitle(title, in: nodes, parent: original.parentId, except: id)
            }
            if let position = patch.position {
                var siblings = nodes.indices.filter { nodes[$0].parentId == nodes[i].parentId && $0 != i }
                    .sorted { TaskNode.precedes(nodes[$0], nodes[$1]) }
                guard position >= 0 else { throw APIClient.Failure.server(status: 400, code: "invalid_input") }
                siblings.insert(i, at: min(position, siblings.count))
                for (rank, j) in siblings.enumerated() { nodes[j].position = rank }
            }
            if nodes[i] != original { nodes[i].origin = "user" }
            if let requested = patch.prepRequested {
                nodes[i].prepRequested = requested
                nodes[i].prepStatus = requested ? "requested" : nil
            }
            if let done = patch.done {
                nodes[i].doneAt = done ? nodes[i].doneAt ?? now : nil
                let allDone = nodes.filter(\.isAction).allSatisfy(\.done)
                rows[index].status = allDone ? "done" : "open"
                rows[index].completedAt = allDone ? now : nil
            }
        } else {
            guard !nodes.contains(where: { $0.parentId == id }) else {
                throw APIClient.Failure.server(status: 409, code: "node_has_children")
            }
            nodes.remove(at: i)
        }
        rows[index].fmTaskNodes = nodes
        return rows[index]
    }

    func plan(for input: SamplePlanner.Input, planner: SamplePlanner?) -> DayPlanDTO {
        var plan = plan(events: input.events.map { BusyInterval(start: $0.start, end: $0.end, title: "", noTaskOnly: $0.noTaskOnly) })
        if let decision = planner?.decide(rows, input: input, windDown: plan.windDownAt) {
            plan.decision = decision
            plan.blocks = decision.blocks.map {
                PlanBlock(kind: "focus", start: $0.start, end: $0.end, taskId: $0.taskId, stepId: $0.actionId, title: $0.title)
            }
            plan.nextAction = decision.blocks.first.map { PlannedAction(taskId: $0.taskId, nodeId: $0.actionId, title: $0.title, start: $0.start) }
        }
        let counts = Set(plan.blocks.compactMap(\.stepId))
        plan.actionCount = counts.count
        plan.spread = rows.filter { $0.status == "open" }.compactMap { spread(for: $0, placed: counts) }
        return plan
    }

    private func spread(for task: TaskDTO, placed ids: Set<UUID>) -> SpreadDTO? {
        let remaining = TaskTree(task.fmTaskNodes ?? []).actions.filter { !$0.done }
        guard !remaining.isEmpty else { return nil }
        let today = Timestamp.planDay(now)
        func day(_ date: String, actions: [TaskNode]) -> SpreadDayDTO {
            let steps = actions.map { node in
                let minutes = node.sampleRemaining(minutes: node.minutes ?? FocusSessionLog.focusMinutes)
                return SpreadStepDTO(actionId: node.id, minutes: Double(minutes), continued: false)
            }
            return SpreadDayDTO(date: date, actionCount: steps.count, minutes: steps.reduce(0) { $0 + $1.minutes }, steps: steps)
        }
        let placed = remaining.filter { ids.contains($0.id) }
        let later = task.dueAt.map { Timestamp.planDay($0) > today } == true ? remaining.filter { !ids.contains($0.id) } : []
        var days: [SpreadDayDTO] = []
        if !placed.isEmpty { days.append(day(today, actions: placed)) }
        if !later.isEmpty { days.append(day(Timestamp.planDay(now.addingTimeInterval(86_400)), actions: later)) }
        return SpreadDTO(taskId: task.id, dueAt: task.dueAt, remainingActions: remaining.count, todayActions: placed.count,
                         days: days, unplacedActions: remaining.count - placed.count - later.count, horizonComplete: true)
    }

    private func plan(events: [BusyInterval]) -> DayPlanDTO {
        let today = Timestamp.planDay(now)
        var blocks: [PlanBlock] = []
        var next: PlannedAction?
        var times = [0, 150, 180].makeIterator()
        for task in rows where task.status == "open" {
            let remaining = TaskTree(task.fmTaskNodes ?? []).actions.filter { !$0.done }
            guard !remaining.isEmpty else { continue }
            for action in remaining.prefix(task.plannedAt == nil ? 2 : 1) {
                guard let offset = times.next() else { break }
                let start = now.addingTimeInterval(TimeInterval(offset * 60)).timeIntervalSince1970 * 1000
                let end = start + Double(action.sampleRemaining(minutes: FocusSessionLog.focusMinutes)) * 60_000
                if next == nil { next = PlannedAction(taskId: task.id, nodeId: action.id, title: action.title, start: start) }
                blocks.append(PlanBlock(kind: "focus", start: start, end: end, taskId: task.id, stepId: action.id, title: action.title))
                blocks.append(PlanBlock(kind: "break", start: end, end: end + FocusSessionLog.breakSeconds * 1000, title: ""))
            }
        }
        let bedtime = Timestamp.planCalendar.startOfDay(for: now).addingTimeInterval(86_400)
        return DayPlanDTO(date: today, level: "steady", blocks: blocks, events: events, windDownAt: bedtime.addingTimeInterval(-3600),
                          bedtimeAt: bedtime, sleepDebtMinutes: 40, nextAction: next)
    }
}

extension TaskNode {
    func sampleRemaining(minutes: Int) -> Int {
        max(5, (minutes * (100 - (progressPercent ?? 0)) + 99) / 100)
    }
}
#endif
