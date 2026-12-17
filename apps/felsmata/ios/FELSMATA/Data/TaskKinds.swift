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

/// 題名だけでも登録できる。量は単位があるときだけ本人が入力する。
struct TaskAddDraft: Equatable {
    enum Kind: Equatable {
        case none
        case auto
        case fixed(String)
    }

    var title = ""
    var goal = ""
    var category: String?
    var hasDue = false
    var due = Date()
    var kind = Kind.none
    var quantityText = ""

    /// backend の tasks.ts（title の max）と同じ。
    static let titleLimit = 120

    var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

    var fixedKind: String? {
        if case .fixed(let kind) = kind { return kind }
        return nil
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

    var goalIsValid: Bool {
        let criteria = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        return criteria.isEmpty || (criteria.utf16.count <= GoalCriteria.rootLimit && GoalCriteria.isSentence(criteria))
    }

    func canSave(spec: TaskKindDTO?) -> Bool {
        !trimmedTitle.isEmpty && trimmedTitle.utf16.count <= Self.titleLimit && goalIsValid
            && (fixedKind == nil || quantityIsValid(in: spec))
    }

    func dueAt(calendar: Calendar = .current) -> Date? {
        guard hasDue, let next = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: due)) else { return nil }
        return next.addingTimeInterval(-60)
    }

    func input(categoryID: UUID?, calendar: Calendar = .current) -> NewTaskInput {
        var input = NewTaskInput(title: trimmedTitle, categoryId: categoryID, dueAt: dueAt(calendar: calendar),
                                 goal: goal.trimmingCharacters(in: .whitespacesAndNewlines))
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
