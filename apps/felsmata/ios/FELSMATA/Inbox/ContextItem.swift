import Foundation

/// `/v1/context` と `/v1/ingestions` が返す文脈の1件。`structured` の中身は `kind` ごとに違う。
struct ContextItemDTO: Codable, Equatable {
    struct Structured: Codable, Equatable {
        var weekdays: [Int]?
        var startMinute: Int?
        var endMinute: Int?
        var blocksCalls: Bool?
        var start: Date?
        var end: Date?
    }

    var id: UUID
    var kind: String
    var statement: String
    var basis: String
    var evidence: String?
    var sourceLabel: String?
    var structured: Structured?
    var status: String
    var proposedStatement: String?
    var replacement: MemoryReplacement?
    var question: String?

    func block(for kind: ContextItem.Kind, name: String) -> LifeBlock? {
        guard let schedule = structured?.schedule(for: kind) else { return nil }
        let block = LifeBlock(id: id, kind: .other, name: name, blocksCalls: structured?.blocksCalls ?? (kind == .commitment),
                              schedule: schedule)
        return block.isValid ? block : nil
    }
}

extension ContextItemDTO.Structured {
    init(from decoder: Decoder) throws {
        do {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            self.init(weekdays: try fields.decodeIfPresent([Int].self, forKey: .weekdays),
                      startMinute: try fields.decodeIfPresent(Int.self, forKey: .startMinute),
                      endMinute: try fields.decodeIfPresent(Int.self, forKey: .endMinute),
                      blocksCalls: try fields.decodeIfPresent(Bool.self, forKey: .blocksCalls),
                      start: try fields.decodeIfPresent(Date.self, forKey: .start),
                      end: try fields.decodeIfPresent(Date.self, forKey: .end))
        } catch {
            self.init()
        }
    }

    /// 本人が入れた時間帯を、サーバーの形にする。
    init(_ block: LifeBlock) {
        self.init()
        switch block.schedule {
        case let .weekly(days, start, end):
            weekdays = days.sorted()
            startMinute = start
            endMinute = end
            blocksCalls = block.blocksCalls
        case let .once(start, end):
            self.start = start
            self.end = end
        case .event:
            break
        }
    }

    func schedule(for kind: ContextItem.Kind) -> LifeBlock.Schedule? {
        switch kind {
        case .routine:
            guard let weekdays, let startMinute, let endMinute else { return nil }
            return .weekly(weekdays: Set(weekdays), startMinute: startMinute, endMinute: endMinute)
        case .commitment:
            return start.map { .once(start: $0, end: end ?? $0.addingTimeInterval(LifeBlock.oneOffDuration)) }
        case .preference, .workStyle, .project:
            return nil
        }
    }
}

struct ContextResponse: Codable {
    var pending: [ContextItemDTO]
    var accepted: [ContextItemDTO]?
}

extension ContextResponse {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        pending = try fields.decodeReadable(forKey: .pending, required: true)
        if fields.contains(.accepted), try !fields.decodeNil(forKey: .accepted) {
            accepted = try fields.decodeReadable(forKey: .accepted)
        }
    }
}

/// `structured` は、本人が時刻を入れたときだけ添える。
struct ContextReplyInput: Codable {
    let accept: Bool
    var structured: ContextItemDTO.Structured?
}

struct IngestionInput: Codable {
    let text: String
    let source: String
    let now: Date
}

struct IngestionResponse: Codable {
    var tasks: [TaskDTO]
    var context: [ContextItemDTO]
}

extension IngestionResponse {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        tasks = try fields.decode([TaskDTO].self, forKey: .tasks)
        context = try fields.decodeReadable(forKey: .context, required: true)
    }
}

/// 本人が「そう」と返すまで計画に使わない、暮らしと仕事の候補。
struct ContextItem: Identifiable, Equatable {
    enum Kind: String {
        case routine, commitment, preference, project
        case workStyle = "work_style"
    }

    let id: UUID
    let kind: Kind
    let statement: String
    let replacement: MemoryReplacement?
    let question: String?
    let isInferred: Bool
    let evidence: String?
    let sourceLabel: String?
    /// 決まった予定と一度きりの予定だけが持つ、この端末に置く時間帯。時刻が届いていなければ nil。
    let block: LifeBlock?

    var needsTime: Bool { block == nil && (kind == .routine || kind == .commitment) }

    /// 確認待ちでないものと、知らない種類は出さない。
    init?(_ row: ContextItemDTO) {
        func trimmed(_ text: String?) -> String? {
            let value = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return value.isEmpty ? nil : value
        }
        guard row.status == "pending", let kind = Kind(rawValue: row.kind),
              let statement = trimmed(row.proposedStatement) ?? trimmed(row.statement) else { return nil }
        if let change = row.replacement {
            guard change.id != row.id, trimmed(change.before) != nil,
                  (change.target == .context) == (kind == .routine || kind == .commitment) else { return nil }
        }
        block = row.block(for: kind, name: statement)
        id = row.id
        self.kind = kind
        self.statement = statement
        replacement = row.replacement
        question = trimmed(row.question)
        isInferred = row.basis != "user_said"
        let excerpt = trimmed(row.evidence)
        evidence = excerpt == question ? nil : excerpt
        sourceLabel = trimmed(row.sourceLabel)
    }
}

extension ContextItem {
    /// 時刻を聞くときの初めの値。文に日付があればその日から始め、曜日は本人が選ぶまで空にする。
    func proposedBlock(now: Date = .now) -> LifeBlock {
        guard kind == .commitment else {
            return LifeBlock(id: id, kind: .other, name: statement, blocksCalls: false,
                             schedule: .weekly(weekdays: [], startMinute: 540, endMinute: 600))
        }
        let calendar = Timestamp.planCalendar
        var phrase = QuickTaskDraft()
        phrase.edit(statement, now: now, calendar: calendar)
        let stated = phrase.suggestion.map { $0.timed ? $0.date : $0.date.addingTimeInterval(9 * 3600) }
        let start = stated ?? calendar.nextDate(after: now, matching: DateComponents(minute: 0), matchingPolicy: .nextTime) ?? now
        return LifeBlock(id: id, kind: .other, name: statement,
                         schedule: .once(start: start, end: start.addingTimeInterval(LifeBlock.oneOffDuration)))
    }
}
