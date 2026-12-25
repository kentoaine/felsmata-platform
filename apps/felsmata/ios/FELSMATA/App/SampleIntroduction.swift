#if DEBUG
import Foundation

struct SampleIntroduction: Encodable {
    struct Item: Encodable {
        let topic: String
        let text: String
        let kind: String
        let basis: String
        let dueOn: String?
        var answer = "pending"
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
            return Item(topic: key, text: topic.answer, kind: key == "report" ? "task" : "memory",
                        basis: key == "outline_first" ? "inferred" : "user_said",
                        dueOn: key == "report" ? friday.map { Timestamp.day($0, calendar: calendar) } : nil)
        }
    }

    mutating func answer(_ body: Data, tasks: inout SampleTasks, memories: inout [MemoryDTO]) throws {
        struct Decision: Decodable { let topic: String; let accept: Bool }
        let decision = try APIClient.decoder.decode(Decision.self, from: body)
        guard let index = items.firstIndex(where: { $0.topic == decision.topic && $0.answer == "pending" }) else { return }
        let item = items[index]
        items[index].answer = decision.accept ? "accepted" : "declined"
        if decision.accept, item.kind == "task" {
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
