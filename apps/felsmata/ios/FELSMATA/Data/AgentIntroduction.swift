import Foundation

struct AgentIntroduction: Decodable, Equatable, Identifiable {
    enum Phase: String, Decodable { case waiting, opened, ready, done }

    struct Item: Decodable, Equatable {
        enum Kind: String, Decodable { case task, memory }
        enum Basis: String, Decodable { case userSaid = "user_said", inferred }
        enum Answer: String, Decodable { case pending, accepted, declined, exists }

        let topic: String
        let text: String
        let kind: Kind
        let basis: Basis
        let dueOn: String?
        let answer: Answer

        fileprivate var isValid: Bool {
            guard !topic.isEmpty, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
            guard let dueOn else { return true }
            guard kind == .task, basis == .userSaid, dueOn.utf8.count == 10,
                  let date = Timestamp.date(day: dueOn, calendar: Timestamp.planCalendar) else { return false }
            return Timestamp.day(date, calendar: Timestamp.planCalendar) == dueOn
        }
    }

    let id: UUID
    let phase: Phase
    let expiresAt: Date
    let speechEnabled: Bool
    let items: [Item]

    var awaitsReply: Bool { phase == .waiting || phase == .opened }
    var current: Item? { items.first { $0.answer == .pending } }
    var remaining: Int { items.count { $0.answer == .pending } }

    private enum CodingKeys: CodingKey { case id, phase, expiresAt, speechEnabled, items }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(UUID.self, forKey: .id)
        phase = try values.decode(Phase.self, forKey: .phase)
        expiresAt = try values.decode(Date.self, forKey: .expiresAt)
        speechEnabled = try values.decode(Bool.self, forKey: .speechEnabled)
        items = try values.decode([Item].self, forKey: .items)
        guard items.count <= 3, Set(items.map(\.topic)).count == items.count, items.allSatisfy(\.isValid),
              !awaitsReply || items.isEmpty, (phase == .ready) == (current != nil) else {
            throw DecodingError.dataCorruptedError(forKey: .items, in: values, debugDescription: "確認項目の形式が違います")
        }
    }
}
