import Foundation

struct PlanCapacity: Codable, Equatable {
    let level: String
    let basis: [String]
    let missing: [String]
    let uncertain: Bool

    var word: String? {
        switch level {
        case "good": "余裕あり"
        case "steady": "ふだんどおり"
        case "low": "控えめ"
        default: nil
        }
    }

    var reasons: [String] { reasons(for: nil) }

    func reasons(for feeling: DayReplies.Feeling?) -> [String] {
        basis.compactMap {
            switch $0 {
            case "sleep_short": "昨夜の睡眠が短め"
            case "sleep_debt": "この1週間の睡眠が短め"
            case "sleep_irregular": "睡眠の時間帯にばらつき"
            case "recovery_low": "回復の目安が低め"
            case "self_tired": feeling?.level == .exhausted ? "「ぐったり」と回答" : "「疲れた」と回答"
            case "self_good": "「元気」と回答"
            case "ease": "控えめに調整"
            default: nil
            }
        }
    }

    var missingInputs: [String] {
        missing.compactMap {
            switch $0 {
            case "sleep": "睡眠"
            case "recovery": "回復"
            case "subjective": "いまの調子"
            default: nil
            }
        }
    }
}

struct CapacityReading: Equatable {
    /// 昨夜の睡眠そのものの段階。
    var sleep: RestLevel
    /// 計画に渡した段階。
    var shared: RestLevel
    var feeling: DayReplies.Feeling?
    var lighterUntil: Date?
    var decision: DayDecision?
    var now: Date
    var hasSleepRecord = false
    var summary: PlanCapacity?

    /// 疲れたと答えてから、軽い作業だけにする長さ。
    static let tiredSpan: TimeInterval = 90 * 60

    private var shapesPlan: Bool { decision?.bands.isEmpty == false }

    /// 今から先で一番高い余力の段階。
    private var highestAhead: Int {
        decision?.bands.filter { $0.end / 1000 > now.timeIntervalSince1970 }.map(\.band).max() ?? 0
    }

    var word: String {
        if let summary, let word = summary.word {
            return summary.uncertain ? word + "（仮）" : word
        }
        switch feeling {
        case .tired: return shapesPlan ? "疲れた・控えめ" : "疲れた"
        case .exhausted: return shapesPlan ? "ぐったり・控えめ" : "ぐったり"
        case .good: return "元気"
        case .usual, nil: break
        }
        let seen: String? = switch sleep {
        case .short, .veryShort: "睡眠短め"
        case .unknown: sleepWord
        case .usual: nil
        }
        guard shapesPlan else { return seen ?? "ふだんどおり" }
        if shared == .usual { return seen ?? (highestAhead <= 1 ? "このあとは軽め" : "ふだんどおり") }
        return seen.map { $0 + "・控えめ" } ?? "控えめの日"
    }

    var sleepWord: String {
        switch sleep {
        case .usual: "ふだんどおり"
        case .short: "ふだんより短め"
        case .veryShort: "ふだんよりかなり短め"
        case .unknown: hasSleepRecord ? "比較の準備中" : "記録なし"
        }
    }

    var feelingWord: String? {
        switch feeling {
        case .tired(let at): "疲れた（\(ClockTime.text(at))）"
        case .exhausted(let at): "ぐったり（\(ClockTime.text(at))）"
        case .usual: "ふつう"
        case .good: "元気"
        case nil: nil
        }
    }

    /// 計画をどう変えたか。結論に余力の帯が無ければ、変えたとは言わない。
    var changes: [String] {
        if let summary, summary.word != nil {
            var lines = summary.reasons(for: feeling)
            if summary.uncertain { lines.append("まだ幅のある見込みです") }
            if !summary.missingInputs.isEmpty { lines.append("未確認　" + summary.missingInputs.joined(separator: "・")) }
            return lines
        }
        guard let decision, shapesPlan else { return ["いまの計画には、まだ反映していません"] }
        var lines: [String] = []
        if let at = feeling?.tiredAt, at.addingTimeInterval(Self.tiredSpan) > now {
            lines.append("\(ClockTime.text(at.addingTimeInterval(Self.tiredSpan)))までは軽い作業が中心")
        } else if let lighterUntil {
            lines.append("\(ClockTime.text(lighterUntil))までは軽いものか、10分だけ")
        }
        if !decision.restKnown {
            lines.append(hasSleepRecord ? "睡眠を比較できるまで、控えめに見積もり" : "睡眠の記録がないので、控えめに見積もり")
        }
        if highestAhead <= 1 {
            lines.append("このあとは軽い作業が中心")
        } else if highestAhead == 2 || shared == .short || shared == .veryShort {
            lines.append("重い作業は1回25分まで")
        }
        if let limit = decision.limitMinutes, limit > 0 {
            lines.append("今日の作業量の目安は\(ClockTime.duration(minutes: limit))")
            if let used = decision.usedMinutes, used >= 0 {
                lines.append("実績とこのあとの予定で\(ClockTime.duration(minutes: used))")
            }
        }
        return lines.isEmpty ? ["ふだんどおりの組み方"] : lines
    }
}

extension Store {
    var capacity: CapacityReading {
        let now = sources.now()
        let day = Timestamp.planDay(now)
        let plan = currentPlan(at: now)
        return CapacityReading(sleep: RestLevel.judge(metrics: metrics, day: day), shared: sharedRest(at: now),
                               feeling: replies.feeling(at: now), lighterUntil: replies.lighterUntil(at: now),
                               decision: plan?.decision, now: now,
                               hasSleepRecord: metrics.last(where: { $0.day == day })?.validSleepMinutes != nil,
                               summary: plan?.capacity)
    }

    func showCapacity() {
        showsCapacity = true
    }
}
