import Foundation

/// 余力の帯とシートに出す言葉。何を見たかは端末の区分から、計画の変化は返ってきた結論から作る。
struct CapacityReading: Equatable {
    /// 昨夜の睡眠そのものの段階。
    var sleep: RestLevel
    /// 計画に渡した段階。
    var shared: RestLevel
    var feeling: DayReplies.Feeling?
    var lighterUntil: Date?
    var decision: DayDecision?
    var now: Date

    /// 疲れたと答えてから、軽い作業だけにする長さ。
    static let tiredSpan: TimeInterval = 90 * 60

    private var shapesPlan: Bool { decision?.bands.isEmpty == false }

    /// 今から先で一番高い余力の段階。
    private var highestAhead: Int {
        decision?.bands.filter { $0.end / 1000 > now.timeIntervalSince1970 }.map(\.band).max() ?? 0
    }

    var word: String {
        switch feeling {
        case .tired: return shapesPlan ? "疲れた・控えめ" : "疲れた"
        case .good: return "元気"
        case .usual, nil: break
        }
        let seen: String? = switch sleep {
        case .short, .veryShort: "睡眠短め"
        case .unknown: "記録なし"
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
        case .unknown: "記録なし"
        }
    }

    var feelingWord: String? {
        switch feeling {
        case .tired(let at): "疲れた（\(ClockTime.text(at))）"
        case .usual: "ふつう"
        case .good: "元気"
        case nil: nil
        }
    }

    /// 計画をどう変えたか。結論に余力の帯が無ければ、変えたとは言わない。
    var changes: [String] {
        guard let decision, shapesPlan else { return ["いまの計画には、まだ反映していません"] }
        var lines: [String] = []
        if case .tired(let at) = feeling, at.addingTimeInterval(Self.tiredSpan) > now {
            lines.append("\(ClockTime.text(at.addingTimeInterval(Self.tiredSpan)))までは軽い作業が中心")
        } else if let lighterUntil {
            lines.append("\(ClockTime.text(lighterUntil))までは軽いものか、10分だけ")
        }
        if !decision.restKnown { lines.append("睡眠の記録がないので、控えめに見積もり") }
        if highestAhead <= 1 {
            lines.append("このあとは軽い作業が中心")
        } else if highestAhead == 2 || shared == .short || shared == .veryShort {
            lines.append("重い作業は1回25分まで")
        }
        if let limit = decision.limitMinutes, limit > 0 { lines.append("今日の作業は合わせて\(ClockTime.duration(minutes: limit))まで") }
        return lines.isEmpty ? ["ふだんどおりの組み方"] : lines
    }
}

extension Store {
    var capacity: CapacityReading {
        let now = sources.now()
        return CapacityReading(sleep: RestLevel.judge(metrics: metrics, day: Timestamp.planDay(now)), shared: sharedRest(at: now),
                               feeling: replies.feeling(at: now), lighterUntil: replies.lighterUntil(at: now),
                               decision: plan?.decision, now: now)
    }

    /// 余力を見に行く入口。どこから来てもホームのシートで開く。
    func showCapacity() {
        tab = .home
        showsCapacity = true
    }
}
