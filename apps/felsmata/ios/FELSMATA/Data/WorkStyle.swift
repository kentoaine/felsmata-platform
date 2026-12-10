import Foundation

// 「進め方」= 類型ごとの工程の重み。変えるのは通話の承認だけで、設定では一覧と「基準に戻す」だけを行う。

struct TaskWeightsResponse: Codable {
    var weights: [TaskWeightDTO]
}

struct TaskWeightDTO: Codable, Equatable, Identifiable {
    var kind: String
    var phaseKey: String
    var multiplier: Double
    var skip: Bool
    var source: String?
    var updatedAt: Date?

    var id: String { "\(kind)/\(phaseKey)" }
}

/// 類型のラベルと工程名、変化の言い方。確認画面と設定で同じ言葉にそろえる。
enum WorkStyle {
    static let wholeKindKey = "*"

    static func kindLabel(_ kind: String, in specs: [TaskKindDTO]) -> String? {
        specs.first { $0.kind == kind }?.label
    }

    static func phaseName(kind: String, phaseKey: String, in specs: [TaskKindDTO]) -> String? {
        if phaseKey == wholeKindKey { return "全体" }
        return specs.first { $0.kind == kind }?.phases.first { $0.key == phaseKey }?.name
    }

    /// 変化の向きと、反映後の倍率を分けて見せる。向きは承認する中身、倍率はそのあとの効き方。
    static func chip(change: String, multiplier: Double) -> String {
        switch change {
        case "skip": "省略"
        case "shorter": "短めに → ×\(number(multiplier))"
        case "longer": "長めに → ×\(number(multiplier))"
        case "restore": "基準に戻す"
        default: "変更"
        }
    }

    /// 設定の一覧の状態。省略が優先で、倍率が1なら基準どおり。
    static func state(skip: Bool, multiplier: Double) -> String {
        if skip { return "省略" }
        if multiplier < 1 { return "短め ×\(number(multiplier))" }
        if multiplier > 1 { return "長め ×\(number(multiplier))" }
        return "基準"
    }

    private static func number(_ value: Double) -> String {
        let text = String(format: "%.2f", value)
        guard text.contains(".") else { return text }
        return text.replacingOccurrences(of: #"0+$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\.$"#, with: "", options: .regularExpression)
    }
}

extension Store {
    func taskWeights() async throws -> [TaskWeightDTO] {
        let response: TaskWeightsResponse = try await api.get("/v1/task-weights")
        return response.weights
    }

    /// 行が無くてもサーバーは 204 を返す。基準に戻すだけで、他の重みには触れない。
    func resetTaskWeight(kind: String, phaseKey: String) async throws {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))
        let kindPart = kind.addingPercentEncoding(withAllowedCharacters: allowed) ?? kind
        let keyPart = phaseKey.addingPercentEncoding(withAllowedCharacters: allowed) ?? phaseKey
        try await api.delete("/v1/task-weights/\(kindPart)/\(keyPart)")
    }
}
