import Foundation

// 追加シートが使う類型の形。サーバーの `GET /v1/task-kinds` の応答。

struct TaskKindsResponse: Codable {
    var kinds: [TaskKindDTO]
}

struct TaskKindDTO: Codable, Equatable, Identifiable {
    struct Phase: Codable, Equatable {
        var key: String
        var name: String
        var todo: String
        var skippable: Bool
    }

    var kind: String
    var label: String
    var unit: String
    var defaultQuantity: Int
    var maxQuantity: Int
    var phases: [Phase]

    var id: String { kind }
    var allowsQuantity: Bool { unit != "分" }

    var phasePreview: String? {
        let core = phases.filter { !$0.skippable }
        let names = (core.isEmpty ? phases : core)
            .map { $0.name.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard let last = names.last else { return nil }
        var examples = Array(names.prefix(2))
        if names.count > 2 { examples.append(last) }
        return examples.joined(separator: "、")
    }
}

extension TaskKindDTO {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        kind = try fields.decode(String.self, forKey: .kind)
        label = try fields.decode(String.self, forKey: .label)
        unit = try fields.decode(String.self, forKey: .unit)
        defaultQuantity = try fields.decode(Int.self, forKey: .defaultQuantity)
        maxQuantity = try fields.decode(Int.self, forKey: .maxQuantity)
        phases = try fields.decodeIfPresent([Phase].self, forKey: .phases) ?? []
    }
}

struct TaskKindSection: Identifiable {
    private enum Group: String, CaseIterable {
        case study = "学業・試験"
        case research = "研究・発表"
        case media = "動画・SNS"
        case other = "その他"

        init(_ kind: String) {
            switch kind {
            case "report", "lab_report", "problemset", "coursework", "exam": self = .study
            case "literature", "slides", "rehearsal", "seminar", "progress", "meeting": self = .research
            case "youtube", "reel", "social_post": self = .media
            default: self = .other
            }
        }
    }

    let title: String
    let kinds: [TaskKindDTO]
    var id: String { title }

    static func grouped(_ kinds: [TaskKindDTO]) -> [Self] {
        let byGroup = Dictionary(grouping: kinds) { Group($0.kind) }
        return Group.allCases.compactMap { group in
            byGroup[group].map { Self(title: group.rawValue, kinds: $0) }
        }
    }
}

extension String {
    /// サーバーの zod の max は UTF-16 の単位で数える。書記素の途中では切らずに、その長さに収まる先頭を返す。
    func clipped(toUTF16 limit: Int) -> String {
        var used = 0
        var result = ""
        for character in self {
            let width = character.utf16.count
            if used + width > limit { break }
            used += width
            result.append(character)
        }
        return result
    }
}

enum TaskField {
    case title, category

    var limit: Int { self == .title ? 120 : 24 }

    func validated(_ text: String) -> String? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty || value.utf16.count > limit ? nil : value
    }
}

enum TaskStartTime {
    static func proposed(_ existing: Date?, now: Date = .now, calendar: Calendar = .current) -> Date {
        if let existing, existing > now { return existing }
        let minute = calendar.dateInterval(of: .minute, for: now)?.start ?? now
        return minute.addingTimeInterval(TimeInterval(15 - calendar.component(.minute, from: now) % 15) * 60)
    }
}

enum TaskDeadline {
    static func date(on day: Date?, preserving previous: Date? = nil, calendar: Calendar = .current) -> Date? {
        guard let day else { return nil }
        let time = previous.map { calendar.dateComponents([.hour, .minute, .second], from: $0) }
        return calendar.date(bySettingHour: time?.hour ?? 23, minute: time?.minute ?? 59,
                             second: time?.second ?? 0, of: day, matchingPolicy: .nextTimePreservingSmallerComponents)
    }
}

/// 題名だけでも登録できる。量は単位があるときだけ本人が入力する。
struct TaskAddDraft: Equatable {
    enum Kind: Equatable {
        case none
        case auto
        case fixed(String)

        func spec(in kinds: [TaskKindDTO]) -> TaskKindDTO? {
            kinds.first { self == .fixed($0.kind) }
        }
    }

    var title = ""
    var category: String?
    var hasDue = false
    var due = Date()
    var plannedAt: Date?
    var kind = Kind.none
    var quantityText = ""

    var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

    var fixedKind: String? {
        if case .fixed(let kind) = kind { return kind }
        return nil
    }

    mutating func selectKind(_ selection: Kind) {
        guard kind != selection else { return }
        kind = selection
        quantityText = ""
    }

    /// 全角の数字は半角に直し、0〜9 以外は落とす。貼り付けや外付けキーボードで混ざる全角・漢数字を保存できない状態で残さない。
    static func asciiDigits(_ text: String) -> String {
        let half = text.applyingTransform(.fullwidthToHalfwidth, reverse: false) ?? text
        return half.filter { ("0"..."9").contains($0) }
    }

    /// 空欄では量を送らない。
    var quantity: Int? {
        let digits = quantityText.trimmingCharacters(in: .whitespaces)
        return digits.isEmpty ? nil : Int(digits)
    }

    func quantityIsValid(in spec: TaskKindDTO?) -> Bool {
        let digits = quantityText.trimmingCharacters(in: .whitespaces)
        guard !digits.isEmpty else { return true }
        guard let quantity = Int(digits), let spec, spec.allowsQuantity else { return false }
        return (1...spec.maxQuantity).contains(quantity)
    }

    func canSave(spec: TaskKindDTO?, now: Date = .now) -> Bool {
        TaskField.title.validated(title) != nil && (fixedKind == nil || quantityIsValid(in: spec))
            && (plannedAt.map { $0 > now } ?? true)
    }

    func dueAt(calendar: Calendar = .current) -> Date? {
        TaskDeadline.date(on: hasDue ? due : nil, calendar: calendar)
    }

    func input(categoryID: UUID?, calendar: Calendar = .current) -> NewTaskInput {
        var input = NewTaskInput(title: trimmedTitle, categoryId: categoryID, dueAt: dueAt(calendar: calendar), plannedAt: plannedAt)
        switch kind {
        case .none: break
        case .auto: input.kind = "auto"
        case .fixed(let kind):
            input.kind = kind
            input.quantity = quantity
        }
        return input
    }
}
