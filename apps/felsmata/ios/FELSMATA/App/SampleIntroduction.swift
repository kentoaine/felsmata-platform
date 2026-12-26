#if DEBUG
import Foundation

struct SampleIntroduction: Encodable {
    private enum Field: CodingKey {
        case topic, key, text, kind, basis, dueOn, answer, question, first, accept

        static let expanded = AgentIntroduction.Format.current == .expanded
        static let name: Self = expanded ? .key : .topic
    }

    struct Item: Encodable {
        let topic: String
        let text: String
        let task: Bool
        let basis: String
        let dueOn: String?
        var answer = "pending"

        func encode(to encoder: Encoder) throws {
            var fields = encoder.container(keyedBy: Field.self)
            try fields.encode(topic, forKey: .name)
            try fields.encode(text, forKey: .text)
            try fields.encode(basis, forKey: .basis)
            try fields.encodeIfPresent(dueOn, forKey: .dueOn)
            try fields.encode(answer, forKey: .answer)
            try fields.encode(task ? "task" : Field.expanded ? "preference" : "memory", forKey: .kind)
            guard Field.expanded else { return }
            try fields.encode(task ? "いま、どんな仕事を進めていますか？" : "どんな進め方が合っていますか？", forKey: .question)
            try fields.encode(true, forKey: .first)
        }
    }

    private struct Decision: Decodable {
        let topic: String
        let accept: Bool

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: Field.self)
            topic = try fields.decode(String.self, forKey: .name)
            accept = try fields.decode(Bool.self, forKey: .accept)
        }
    }

    let id = UUID()
    let expiresAt = Date.now.addingTimeInterval(86_400)
    let speechEnabled = false
    private(set) var phase = "ready"
    private(set) var items: [Item]

    init(now: Date) {
        let calendar = Timestamp.planCalendar
        let friday = calendar.nextDate(after: now, matching: DateComponents(hour: 17, weekday: 6), matchingPolicy: .nextTime)
        items = ["report", "outline_first", "small_steps"].compactMap { key in
            guard let topic = AgentIntroduction.topics[key] else { return nil }
            return Item(topic: key, text: topic.answer, task: key == "report",
                        basis: key == "outline_first" ? "inferred" : "user_said",
                        dueOn: key == "report" ? friday.map { Timestamp.day($0, calendar: calendar) } : nil)
        }
    }

    mutating func answer(_ body: Data, tasks: inout SampleTasks, memories: inout [MemoryDTO]) throws {
        let decision = try APIClient.decoder.decode(Decision.self, from: body)
        guard let index = items.firstIndex(where: { $0.topic == decision.topic && $0.answer == "pending" }) else { return }
        let item = items[index]
        items[index].answer = decision.accept ? "accepted" : "declined"
        if decision.accept, item.task {
            if tasks.rows.contains(where: { $0.title == item.text }) {
                items[index].answer = "exists"
            } else {
                let due = item.dueOn.flatMap { Timestamp.date(day: $0, calendar: Timestamp.planCalendar) }
                _ = tasks.create(NewTaskInput(title: item.text, dueAt: due?.addingTimeInterval(86_340), source: "mcp"))
            }
        } else if decision.accept {
            if memories.contains(where: { $0.body == item.text }) {
                items[index].answer = "exists"
            } else {
                memories.append(MemoryDTO(id: UUID(), kind: "long", body: item.text, contextKind: "way"))
            }
        }
        if !items.contains(where: { $0.answer == "pending" }) { phase = "done" }
    }
}
#endif
