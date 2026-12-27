#if DEBUG
import Foundation

/// 確認待ちの候補の代役。返事も同じ文章の取り込みも、繰り返して増えない。
struct SampleContext {
    private(set) var rows: [ContextItemDTO]
    private var ingested: [String: (tasks: [TaskDTO], context: [UUID])] = [:]

    init(now: Date, previous: MemoryDTO? = nil) {
        let calendar = Timestamp.planCalendar
        let evening = calendar.startOfDay(for: now).addingTimeInterval(TimeInterval(3 * 86_400 + 18 * 3600))
        rows = [
            ContextItemDTO(id: UUID(), kind: "routine", statement: "火曜と木曜の夜はバイト", basis: "user_said",
                           evidence: "火木は18時から22時までバイトが入ってる", sourceLabel: "仕事の AI",
                           structured: .init(weekdays: [3, 5], startMinute: 1080, endMinute: 1320), status: "pending"),
            ContextItemDTO(id: UUID(), kind: "work_style", statement: "資料は見出しを決めてから書く", basis: "inferred",
                           evidence: "先に見出しだけ並べてほしいと3回頼んでいる", sourceLabel: "仕事の AI", status: "pending"),
            ContextItemDTO(id: UUID(), kind: "commitment", statement: "歯医者", basis: "user_said",
                           structured: .init(start: evening), status: "pending"),
        ]
        if let previous {
            let proposal = "端末にメモする"
            let question = "「\(previous.body)」を「\(proposal)」に更新しますか？"
            let change = MemoryReplacement(target: .memory, id: previous.id, before: previous.body, relation: "refines")
            let item = ContextItemDTO(id: UUID(), kind: "work_style", statement: question, basis: "user_said",
                                      status: "pending", proposedStatement: proposal, replacement: change, question: question)
            rows.insert(item, at: 0)
        }
    }

    var pending: [ContextItemDTO] { rows.filter { $0.status == "pending" } }

    /// 予定は、時刻が添うまで受理しない。
    mutating func reply(_ id: UUID, _ input: ContextReplyInput) -> (row: ContextItemDTO?, refusal: String?) {
        guard let index = rows.firstIndex(where: { $0.id == id }) else { return (nil, "context_not_found") }
        guard rows[index].status == "pending" else { return (rows[index], nil) }
        if input.accept {
            rows[index].structured = input.structured ?? rows[index].structured
            if ["routine", "commitment"].contains(rows[index].kind), rows[index].structured == nil { return (nil, "structured_required") }
            if let proposed = rows[index].proposedStatement {
                rows[index].statement = proposed
                rows[index].question = nil
                rows[index].proposedStatement = nil
            }
        }
        rows[index].status = input.accept ? "accepted" : "rejected"
        return (rows[index], nil)
    }

    private static func context(from line: String) -> ContextItemDTO? {
        let kind = line.contains("がいい") ? "preference" : line.hasPrefix("毎週") ? "routine"
            : line.firstMatch(of: #/^[0-9]+月[0-9]+日\h/#) != nil ? "commitment" : nil
        return kind.map { ContextItemDTO(id: UUID(), kind: $0, statement: line, basis: "user_said", evidence: line, status: "pending") }
    }

    /// 「がいい」を含む行は好み、「毎週」と日付で始まる行は時刻のない予定、ほかの行はタスクの候補にする。
    mutating func ingest(_ input: IngestionInput, create: (NewTaskInput) -> TaskDTO) -> IngestionResponse {
        if ingested[input.text] == nil {
            let lines = input.text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            let found = lines.compactMap(Self.context)
            let tasks = lines.filter { Self.context(from: $0) == nil }.map {
                create(NewTaskInput(title: String($0.prefix(TaskField.title.limit)), status: "inbox", source: input.source))
            }
            rows += found
            ingested[input.text] = (tasks, found.map(\.id))
        }
        let result = ingested[input.text]
        return IngestionResponse(tasks: result?.tasks ?? [], context: rows.filter { result?.context.contains($0.id) == true })
    }
}
#endif
