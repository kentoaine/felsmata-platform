import Foundation

/// サーバーが組んだ今日の結論。読めない要素だけを落とし、知らない値が増えても画面を止めない。
struct DayDecision: Codable, Equatable {
    var blocks: [Piece] = []
    var next: Next?
    var bands: [Span] = []
    var restKnown = true
    var outlooks: [Outlook] = []
    var startBy: [StartBy] = []
    var breakdownSuggestions: [BreakdownSuggestion] = []
    var alternatives: [Alternative] = []
    var milestones: [Milestone] = []
    var limitMinutes: Int?
    var usedMinutes: Int?
    var question: Question?

    struct Piece: Codable, Equatable {
        struct Part: Codable, Equatable {
            var index = 0
            var more = false
        }

        var actionId: UUID
        var taskId: UUID
        var title: String
        var start: Double
        var end: Double
        var part = Part()
        var need = 1
        var reasons: [Reason] = []
        var agreed = false
        var starter = false

        var startDate: Date { Date(timeIntervalSince1970: start / 1000) }
        var minutes: Int { Int(((end - start) / 60_000).rounded()) }
        var target: FocusTarget { FocusTarget(taskID: taskId, nodeID: actionId) }
        /// これより軽い手が無い大きさ。
        var isLight: Bool { need <= 1 || minutes <= 10 }
    }

    struct Reason: Codable, Equatable {
        enum Kind: String, Codable, CaseIterable {
            case dueSoon = "due_soon"
            case fitsGap = "fits_gap"
            case mustToday = "must_today"
            case startToday = "start_today"
            case agreed
            case shortRest = "short_rest"
            case unknownRest = "unknown_rest"
            case suitsTime = "suits_time"
            case suitsPlace = "suits_place"
            case overAvoid = "over_avoid"
            case starter
        }

        var kind: Kind
        var dueAt: Double?
        var minutes: Int?
    }

    enum Next: Equatable {
        case start(Piece)
        case wait(Piece)
        case rest(until: Date)
        case windDown
        case clear
    }

    struct Span: Codable, Equatable {
        var start: Double
        var end: Double
        var band: Int
    }

    struct Outlook: Codable, Equatable {
        enum Level: String, Codable { case ok, tight, short, overdue, unknown }
        enum Remedy: String, Codable { case prep, move, split, ask }

        var taskId: UUID
        var dueAt: Double
        var outlook: Level
        var shortageMinutes = 0
        var estimated = false
        var remedies: [Remedy] = []

        var dueDate: Date { Date(timeIntervalSince1970: dueAt / 1000) }
    }

    struct StartBy: Codable, Equatable {
        enum State: String, Codable { case today, ahead, started, unknown }
        let taskId: UUID
        let day: String?
        let state: State
    }

    struct BreakdownSuggestion: Codable, Equatable {
        let taskId: UUID
        let actionId: UUID
    }

    struct Milestone: Codable, Equatable {
        let taskId: UUID
        let goalId: UUID
        let plannedDay: String?
        let latestDay: String
        let slackDays: Int
    }

    struct Question: Codable, Equatable {
        struct Option: Codable, Equatable, Identifiable {
            var id: String
            var label: String
            var outcome: String
        }

        enum Topic: String, Codable { case shortage, context, task, evening, progress }

        var id: String
        var text: String
        var options: [Option]
        var topic: Topic?
        var taskId: UUID?
        var contextId: UUID?
        /// 答えで計画が大きく変わる。真のときだけ、通知と通話でも聞く。
        var contact = false
        var expiresAt: Double?

        func isOpen(at now: Date) -> Bool { closesAt.map { $0 > now } ?? true }
        var closesAt: Date? { expiresAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    }
}

extension DayDecision {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        blocks = try fields.decodeReadable(forKey: .blocks)
        next = try? fields.decode(Next.self, forKey: .next)
        bands = try fields.decodeReadable(forKey: .bands)
        restKnown = try fields.decodeIfPresent(Bool.self, forKey: .restKnown) ?? true
        outlooks = try fields.decodeReadable(forKey: .outlooks)
        startBy = try fields.decodeReadable(forKey: .startBy)
        breakdownSuggestions = try fields.decodeReadable(forKey: .breakdownSuggestions)
        alternatives = (try? fields.decodeReadable(forKey: .alternatives)) ?? []
        milestones = try fields.decodeReadable(forKey: .milestones)
        limitMinutes = try fields.decodeIfPresent(Double.self, forKey: .limitMinutes).map { Int($0) }
        usedMinutes = try fields.decodeIfPresent(Double.self, forKey: .usedMinutes).map { Int($0) }
        question = (try? fields.decodeIfPresent(Question.self, forKey: .question)).flatMap { $0.options.isEmpty ? nil : $0 }
    }

    /// `decision` を返さないサーバーの計画から、同じ画面を作るための結論。
    init(legacy plan: DayPlanDTO) {
        blocks = plan.blocks.compactMap { block in
            guard block.kind == "focus", let taskId = block.taskId, let actionId = block.stepId else { return nil }
            return Piece(actionId: actionId, taskId: taskId, title: block.title, start: block.start, end: block.end)
        }
        next = plan.nextAction.map { action in
            .start(blocks.first { $0.target == action.target && $0.start == action.start }
                ?? Piece(actionId: action.nodeId, taskId: action.taskId, title: action.title, start: action.start,
                         end: action.start + FocusSessionLog.focusSeconds * 1000))
        } ?? .clear
    }
}

extension DayDecision.Piece {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        actionId = try fields.decode(UUID.self, forKey: .actionId)
        taskId = try fields.decode(UUID.self, forKey: .taskId)
        title = try fields.decode(String.self, forKey: .title)
        start = try fields.decode(Double.self, forKey: .start)
        end = try fields.decode(Double.self, forKey: .end)
        part = try fields.decodeIfPresent(Part.self, forKey: .part) ?? Part()
        need = try fields.decodeIfPresent(Int.self, forKey: .need) ?? 1
        reasons = try fields.decodeReadable(forKey: .reasons)
        agreed = try fields.decodeIfPresent(Bool.self, forKey: .agreed) ?? false
        starter = try fields.decodeIfPresent(Bool.self, forKey: .starter) ?? false
    }
}

extension DayDecision.Outlook {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        taskId = try fields.decode(UUID.self, forKey: .taskId)
        dueAt = try fields.decode(Double.self, forKey: .dueAt)
        outlook = try fields.decode(Level.self, forKey: .outlook)
        shortageMinutes = try fields.decodeIfPresent(Double.self, forKey: .shortageMinutes).map { Int($0.rounded(.up)) } ?? 0
        estimated = try fields.decodeIfPresent(Bool.self, forKey: .estimated) ?? false
        remedies = try fields.decodeReadable(forKey: .remedies)
    }
}

extension DayDecision.Question {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        id = try fields.decode(String.self, forKey: .id)
        text = try fields.decode(String.self, forKey: .text)
        options = try fields.decode([Option].self, forKey: .options)
        topic = try? fields.decode(Topic.self, forKey: .topic)
        taskId = try fields.decodeIfPresent(UUID.self, forKey: .taskId)
        contextId = try fields.decodeIfPresent(UUID.self, forKey: .contextId)
        contact = topic == .progress ? false : try fields.decodeIfPresent(Bool.self, forKey: .contact) ?? false
        expiresAt = try fields.decodeIfPresent(Double.self, forKey: .expiresAt)
    }
}

extension DayDecision.Next: Codable {
    private enum CodingKeys: CodingKey { case kind, block, until }
    private enum Kind: String, Codable {
        case start, wait, rest, clear
        case windDown = "wind_down"
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        switch try fields.decode(Kind.self, forKey: .kind) {
        case .start: self = .start(try fields.decode(DayDecision.Piece.self, forKey: .block))
        case .wait: self = .wait(try fields.decode(DayDecision.Piece.self, forKey: .block))
        case .rest: self = .rest(until: Date(timeIntervalSince1970: try fields.decode(Double.self, forKey: .until) / 1000))
        case .windDown: self = .windDown
        case .clear: self = .clear
        }
    }

    func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .start(let piece):
            try fields.encode(Kind.start, forKey: .kind)
            try fields.encode(piece, forKey: .block)
        case .wait(let piece):
            try fields.encode(Kind.wait, forKey: .kind)
            try fields.encode(piece, forKey: .block)
        case .rest(let until):
            try fields.encode(Kind.rest, forKey: .kind)
            try fields.encode(until.timeIntervalSince1970 * 1000, forKey: .until)
        case .windDown: try fields.encode(Kind.windDown, forKey: .kind)
        case .clear: try fields.encode(Kind.clear, forKey: .kind)
        }
    }
}

private struct Readable<Element: Decodable>: Decodable {
    let value: Element?

    init(from decoder: Decoder) throws { value = try? Element(from: decoder) }
}

extension KeyedDecodingContainer {
    func decodeReadable<Element: Decodable>(forKey key: Key, required: Bool = false) throws -> [Element] {
        let rows = required ? try decode([Readable<Element>].self, forKey: key)
                            : try decodeIfPresent([Readable<Element>].self, forKey: key) ?? []
        return rows.compactMap(\.value)
    }
}
