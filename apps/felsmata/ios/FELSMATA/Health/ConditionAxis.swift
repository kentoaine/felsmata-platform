import Foundation

/// 軸ごとの段階。high = 余裕がある側、low = 余裕が少ない側。サーバーへはこの列挙だけを送る。
enum AxisBand: String, Codable, Equatable {
    case high, mid, low
}

struct ConditionAxis: Equatable {
    enum Kind: String, CaseIterable {
        case sleep, recovery, schedule
    }

    enum Status: Equatable {
        case judged(score: Int, band: AxisBand)
        /// 本人のふだんと比べられるだけの日数がまだない。
        case learning(remainingDays: Int)
        /// ふだんの記録はあるが、今日の記録がまだない。前の日の値で代わりにしない。
        case waiting
        /// 記録そのものがない（連携していない）。
        case none
    }

    let kind: Kind
    var status: Status
    /// 何と比べてどうか。端末の中だけで使い、サーバーへは送らない。
    var basis: String?

    var score: Int? {
        if case let .judged(score, _) = status { return score }
        return nil
    }

    var band: AxisBand? {
        if case let .judged(_, band) = status { return band }
        return nil
    }

    var title: String {
        switch kind {
        case .sleep: "睡眠"
        case .recovery: "回復"
        case .schedule: "予定"
        }
    }

    /// 段階の言葉。ブッチングの言葉に合わせ、回復は本人のふだんと比べた言い方にする。
    var word: String? {
        guard let band else { return nil }
        switch (kind, band) {
        case (.sleep, .high): return "長め"
        case (.sleep, .mid): return "基準付近"
        case (.sleep, .low): return "短め"
        case (.recovery, .high): return "ふだんより高め"
        case (.recovery, .mid): return "ふだん並み"
        case (.recovery, .low): return "ふだんより低め"
        case (.schedule, .high): return "ゆとりあり"
        case (.schedule, .mid): return "ゆとり少なめ"
        case (.schedule, .low): return "ゆとりほぼなし"
        }
    }

    /// 点数が出ていないときに、行に出す一言。
    var pendingMessage: String? {
        switch status {
        case .judged: nil
        case let .learning(remaining): "データがたまるまであと\(remaining)日"
        case .waiting: "今日の記録を待っています"
        case .none: kind == .schedule ? "カレンダーが連携されていません" : "記録がありません"
        }
    }

    static func band(_ kind: Kind, score: Int) -> AxisBand {
        let midFloor = kind == .schedule ? 40 : 50
        return score >= 70 ? .high : score >= midFloor ? .mid : .low
    }

    static func judged(_ kind: Kind, score: Int, basis: String?) -> Self {
        Self(kind: kind, status: .judged(score: score, band: band(kind, score: score)), basis: basis)
    }
}

/// どの軸が今日の目安を下げて（上げて）いるか。規則はサーバーの conditionDrivers と同じ
/// （backend/rhythm/fixtures/condition-drivers.json を両方のテストで読む）。
struct ConditionDrivers: Equatable {
    enum Direction: String, Equatable {
        case down, up, level
    }

    var direction: Direction
    var axes: [ConditionAxis.Kind]

    init(direction: Direction, axes: [ConditionAxis.Kind]) {
        self.direction = direction
        self.axes = axes
    }

    init(bands: [ConditionAxis.Kind: AxisBand]) {
        let order = ConditionAxis.Kind.allCases
        let down = order.filter { bands[$0] == .low }
        let up = order.filter { bands[$0] == .high }
        if !down.isEmpty {
            self.init(direction: .down, axes: down)
        } else if !up.isEmpty {
            self.init(direction: .up, axes: up)
        } else {
            self.init(direction: .level, axes: [])
        }
    }

    /// 1行の説明。原因は断定せず、本人のふだん（睡眠は6時間の目安）と比べた向きだけを言う。
    func headline(level: String?) -> String {
        switch direction {
        case .down:
            return axes.map { kind in
                switch kind {
                case .sleep: "睡眠が短め"
                case .recovery: "回復の傾向がふだんより低め"
                case .schedule: "予定のゆとりがほぼない"
                }
            }.joined(separator: "、")
        case .up:
            return axes.map { kind in
                switch kind {
                case .sleep: "睡眠が長め"
                case .recovery: "回復の傾向がふだんより高め"
                case .schedule: "予定にゆとりがある"
                }
            }.joined(separator: "、")
        case .level:
            switch level {
            case "low": return "どの軸も大きくは外れていないが、全体に少し低め"
            case "good": return "どの軸も大きくは外れていないが、全体に少し高め"
            default: return "大きく外れた軸はなし"
            }
        }
    }
}
