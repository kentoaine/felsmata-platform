import Foundation

// 「進め方」= 種類ごとに省略する工程。変えるのは通話の承認だけで、設定では一覧と「基準に戻す」だけを行う。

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

    static func supports(_ weight: WeightChangeDTO) -> Bool {
        weight.phaseKey != wholeKindKey && (weight.skip ? weight.change == "skip" : weight.change == "restore")
    }

    static func chip(skip: Bool) -> String { skip ? "省略" : "省略を取り消す" }
}

extension Store {
    func taskWeights() async throws -> [TaskWeightDTO] {
        let response: TaskWeightsResponse = try await api.get("/v1/task-weights")
        return response.weights.filter { $0.skip && $0.phaseKey != WorkStyle.wholeKindKey }
    }

    /// 行が無くてもサーバーは 204 を返す。基準に戻すだけで、他の重みには触れない。
    func resetTaskWeight(kind: String, phaseKey: String) async throws {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))
        let kindPart = kind.addingPercentEncoding(withAllowedCharacters: allowed) ?? kind
        let keyPart = phaseKey.addingPercentEncoding(withAllowedCharacters: allowed) ?? phaseKey
        try await api.delete("/v1/task-weights/\(kindPart)/\(keyPart)")
    }
}
