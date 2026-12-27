import Foundation

/// いつもの AI に、この人のことを聞く 1 回の対話。形はサーバーの契約（`/v1/mcp/introductions`）と同じ。
struct Introduction: Codable, Equatable, Identifiable {
    enum Phase: String, Codable { case waiting, talking, review, done }

    /// 質問表の欄。AI ごとに知っていることが違うので、どの AI にも全部を聞く。このiPhoneに残す基礎情報も、同じ欄で分ける。
    enum Question: String, Codable, CaseIterable {
        case role, projects, people, tasks, routine, rhythm, blockers, tools
    }

    struct Item: Codable, Equatable, Identifiable {
        enum Basis: String, Codable { case userSaid = "user_said", inferred }
        enum Answer: String, Codable {
            case pending, accepted, declined, exists

            var kept: Bool { self == .accepted || self == .exists }
        }

        let id: UUID
        var text: String
        let basis: Basis
        var evidence: String?
        let dueOn: String?
        var answer: Answer
        let masked: Bool
        let createdTask: UUID?
        /// 用件が属するプロジェクトの呼び名。
        var project: String?

        /// 相手が話し終えても候補の ID が無い用件。サーバーの受け取れる件数を超えて、候補に入らなかった。
        var leftOut: Bool { answer == .pending && createdTask == nil }
    }

    /// 答えの抜けから、サーバーが足した問い。答えは同じ欄の `items` に入る。
    struct FollowUp: Codable, Equatable {
        var ask: String
        let state: Turn.State
    }

    struct Turn: Codable, Equatable, Identifiable {
        enum State: String, Codable { case asked, answered }

        let question: Question
        let ask: String
        var state: State
        var items: [Item]
        var followUps: [FollowUp] = []

        var id: Question { question }
    }

    let id: UUID
    var phase: Phase
    let expiresAt: Date
    let client: AgentKind
    let sourceLabel: String
    let speechEnabled: Bool
    var turns: [Turn]

    var items: [Item] { turns.flatMap(\.items) }
    /// 挙がった用件。
    var tasks: [Item] { turns.filter { $0.question == .tasks }.flatMap(\.items) }
    /// 本人が ✓ か ✗ を選ぶ答え。用件は 1 件ずつ受け入れず、候補のまま確かめるので含めない。
    var pending: [Item] { turns.filter { $0.question != .tasks }.flatMap(\.items).filter { $0.answer == .pending } }
    /// サーバーが候補にした用件のうち、見送っていないもの。
    var candidates: [Item] { tasks.filter { $0.answer == .pending && !$0.leftOut } }
    var awaitsAgent: Bool { phase == .waiting || phase == .talking }

    /// サーバーの文を、端末で伏せた文に置き換える。元の文は手元に残さない。
    func masked(by mask: NameMask) -> Introduction {
        var copy = self
        for turn in copy.turns.indices {
            for item in copy.turns[turn].items.indices {
                copy.turns[turn].items[item].text = mask.masked(turns[turn].items[item].text)
                copy.turns[turn].items[item].evidence = turns[turn].items[item].evidence.map(mask.masked)
                copy.turns[turn].items[item].project = turns[turn].items[item].project.map(mask.masked)
            }
            for extra in copy.turns[turn].followUps.indices {
                copy.turns[turn].followUps[extra].ask = mask.masked(turns[turn].followUps[extra].ask)
            }
        }
        return copy
    }
}

extension Introduction.Turn {
    /// 深掘りの問いを返さない版のサーバーの答えも読む。
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        question = try fields.decode(Introduction.Question.self, forKey: .question)
        ask = try fields.decode(String.self, forKey: .ask)
        state = try fields.decode(State.self, forKey: .state)
        items = try fields.decode([Introduction.Item].self, forKey: .items)
        followUps = try fields.decodeIfPresent([Introduction.FollowUp].self, forKey: .followUps) ?? []
    }
}

extension Introduction {
    struct Request: Encodable {
        let connectionId: UUID
        var questions = Question.allCases
        /// つながっている AI にあとから聞くとき。受付の時間が 24 時間になる。
        var followUp: Bool?
    }

    struct Decision: Encodable, Equatable {
        let item: UUID
        let accept: Bool
        let text: String
    }

    enum Speech: Encodable, Equatable {
        case question(Question)
        case item(UUID, text: String)

        private enum CodingKeys: CodingKey { case question, item, text }

        func encode(to encoder: Encoder) throws {
            var fields = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .question(let question):
                try fields.encode(question, forKey: .question)
            case .item(let id, let text):
                try fields.encode(id, forKey: .item)
                try fields.encode(text, forKey: .text)
            }
        }
    }
}

extension APIClient {
    private static let introductions = "/v1/mcp/introductions"

    func issueLink(for client: AgentKind) async throws -> AgentLink {
        try await send("POST", "/v1/mcp/links", ["client": client])
    }

    func startIntroduction(_ request: Introduction.Request) async throws -> Introduction {
        try await send("POST", Self.introductions, request)
    }

    func introduction(_ id: UUID) async throws -> Introduction {
        try await get("\(Self.introductions)/\(id.uuidString)")
    }

    /// タスクの反映は、分解を待つので長めに取る。
    func answerIntroduction(_ id: UUID, _ decision: Introduction.Decision) async throws -> Introduction {
        try await send("PATCH", "\(Self.introductions)/\(id.uuidString)", decision, timeout: 60)
    }

    func closeIntroduction(_ id: UUID) async throws {
        try await delete("\(Self.introductions)/\(id.uuidString)")
    }

    func speech(_ speech: Introduction.Speech, in id: UUID) async throws -> Data {
        try await audio("\(Self.introductions)/\(id.uuidString)/speech", speech)
    }
}
