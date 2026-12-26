import Foundation

extension AgentIntroduction {
    enum Format {
        case topics, expanded

        static let current: Self = Bundle.main.object(forInfoDictionaryKey: "FELSMATAIntroductionV2") as? String == "YES" ? .expanded : .topics
        var suffix: String { self == .expanded ? "?v=2" : "" }

        func read(_ path: String, api: APIClient) async throws -> AgentIntroduction {
            switch self {
            case .topics: return try await api.get(path)
            case .expanded:
                let result: Expanded = try await api.get(path + suffix)
                return result.exchange
            }
        }

        func send<Body: Encodable>(_ method: String, _ path: String, _ body: Body, api: APIClient) async throws -> AgentIntroduction {
            switch self {
            case .topics: return try await api.send(method, path, body)
            case .expanded:
                let result: Expanded = try await api.send(method, path + suffix, body)
                return result.exchange
            }
        }
    }

    struct Expanded: Decodable {
        let exchange: AgentIntroduction

        private struct Candidate: Decodable {
            let key: String
            let kind: Detail.Kind
            let text: String
            let basis: Item.Basis
            let evidence: String?
            let question: String
            let dueOn: String?
            let answer: Item.Answer
            let first: Bool?
            let pendingContextId: UUID?
            let replacement: MemoryReplacement?

            var item: Item? {
                guard !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
                let detail = Detail(kind: kind, question: question, evidence: evidence, first: first == true)
                let item = Item(topic: key, text: text, kind: kind == .task ? .task : .memory, basis: basis,
                                dueOn: dueOn, answer: answer, detail: detail, pendingContextId: pendingContextId,
                                replacement: replacement, question: question)
                return item.isValid ? item : nil
            }
        }

        private enum CodingKeys: CodingKey { case id, phase, expiresAt, speechEnabled, items, sourceLabel }

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            let phase = try fields.decode(Phase.self, forKey: .phase)
            let rows: [Candidate] = try fields.decodeReadable(forKey: .items)
            var keys = Set<String>()
            let items = Array(rows.compactMap(\.item).filter { keys.insert($0.topic).inserted }.prefix(12))
            guard (phase != .waiting && phase != .opened) || items.isEmpty,
                  phase != .done || !items.contains(where: { $0.answer == .pending }) else {
                throw DecodingError.dataCorruptedError(forKey: .items, in: fields, debugDescription: "確認項目の状態が違います")
            }
            exchange = try AgentIntroduction(
                id: fields.decode(UUID.self, forKey: .id), phase: phase,
                expiresAt: fields.decode(Date.self, forKey: .expiresAt),
                speechEnabled: fields.decodeIfPresent(Bool.self, forKey: .speechEnabled) ?? false,
                items: items, sourceLabel: fields.decodeIfPresent(String.self, forKey: .sourceLabel))
        }
    }

    struct Detail: Equatable {
        enum Kind: String, Decodable {
            case task, habit, preference, schedule
            var label: String {
                switch self {
                case .task: "タスク"
                case .habit: "習慣"
                case .preference: "好み"
                case .schedule: "予定"
                }
            }
        }

        let kind: Kind
        let question: String
        let evidence: String?
        let first: Bool
    }
}
