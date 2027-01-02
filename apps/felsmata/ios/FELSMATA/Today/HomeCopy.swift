import Foundation

/// ホームの短い言葉。計画が返した事実だけを言葉にする。
enum HomeCopy {
    static let start = "始める"
    static let startEarly = "今から始める"
    static let notNow = "今はしない"
    static let lighter = "軽く"
    static let endRest = "休みを終える"
    static let addTask = "追加する"
    static let seeTasks = "タスクを見る"
    static let retry = "もう一度"
    static let prepared = "資料あり"
    static let more = "続きあり"
    static let answerByCall = "話して答える"
    static let questionCall = "1つだけ確かめる"
    static let questionBody = "\(questionCall)・30秒"

    static func line(for card: NowCard, deadlineAtRisk: Bool = false) -> String {
        switch card {
        case .start: "まずは1つ、始めよう。"
        case .wait: "次まで、ひと息。"
        case .rest: "少し休もう。"
        case .windDown: "そろそろ、寝る準備。"
        case .missedApproval: "残りの予定を見直そう。"
        case .clear(true) where deadlineAtRisk: "締切の見通しを確認しよか。"
        case .clear(let hasOpenTasks): hasOpenTasks ? "今日の分は、ここまで。" : "今日は何をしよう？"
        case .failed: "つながらない。あとでもう一度。"
        case .loading: "今日を組んでいるところ。"
        }
    }

    static func heading(for card: NowCard, now: Date) -> String {
        switch card {
        case .start, .loading: "今やること"
        case .wait(let piece): "次は\(ClockTime.text(piece.startDate))"
        case .rest(let until): "\(max(1, Int((until.timeIntervalSince(now) / 60).rounded(.up))))分休む"
        case .windDown: "寝る準備"
        case .clear(let hasOpenTasks): hasOpenTasks ? "今日の分はここまで" : "やることなし"
        case .missedApproval: "確定した時間を過ぎた未完了の作業があります"
        case .failed: "計画を読み込めませんでした"
        }
    }

    /// 選んだ理由の1行。計画が理由を返さないときは、締切だけを端末の記録から出す。
    static func reason(_ piece: DayDecision.Piece, dueAt: Date?, sleep: RestLevel, now: Date) -> String {
        let reasons = piece.reasons.prefix(2).compactMap { text($0, piece: piece, sleep: sleep, now: now) }
        if !reasons.isEmpty { return reasons.joined(separator: "・") }
        if let dueAt, dueAt.timeIntervalSince(now) < 48 * 3600 { return due(dueAt, now: now) }
        return "今日の計画の次の1つ"
    }

    private static func text(_ reason: DayDecision.Reason, piece: DayDecision.Piece, sleep: RestLevel, now: Date) -> String? {
        switch reason.kind {
        case .dueSoon: return reason.dueAt.map { due(Date(timeIntervalSince1970: $0 / 1000), now: now) }
        case .fitsGap: return reason.minutes.map { "空き\($0)分に収まる" }
        case .mustToday: return "今日のうちに進めたい分"
        case .agreed: return "自分で決めた時間"
        // 睡眠が短い日だけ睡眠の話をする。ほかの理由で抑えた日は、理由を言わない。
        case .shortRest: return sleep == .short || sleep == .veryShort ? "睡眠が短めなので小さめに" : "今日は控えめに"
        case .unknownRest: return "睡眠の記録がないので控えめに"
        case .suitsTime: return "進めやすい時間帯"
        case .suitsPlace: return "この場所でできる"
        case .overAvoid: return "避けたい時間だけど、今日必要な分"
        case .starter: return "まず\(piece.minutes)分だけ"
        }
    }

    /// 通知の用件。質問の文には予定や暮らしのことが入るので、タスク名のほかは出さない。
    static func questionTitle(_ topic: DayDecision.Question.Topic?, task: String?) -> String {
        switch (topic, task) {
        case (.shortage, let task?): "「\(task)」を締切に間に合わせる手"
        case (.task, let task?): "「\(task)」の進め方"
        case (.evening, _): "夕方の予定"
        case (.context, _): "予定の確認"
        default: "今日の計画"
        }
    }

    /// 答えから端末に置く時間帯の名前。
    static func answeredName(_ topic: DayDecision.Question.Topic?) -> String {
        topic == .evening ? "夕方の予定" : "予定"
    }

    static func deadline(_ date: Date, now: Date) -> String {
        TaskMapping.dueText(date, now: now, includingTime: ClockTime.minutes(date) != 23 * 60 + 59)
    }

    private static func due(_ date: Date, now: Date) -> String {
        date <= now ? "締切を過ぎている" : "\(deadline(date, now: now))が締切"
    }

    static func shortage(_ outlook: DayDecision.Outlook, title: String, now: Date) -> (title: String, detail: String) {
        guard outlook.outlook != .overdue else { return (title, "締切を過ぎています") }
        let amount = "\(outlook.estimated ? "およそ" : "")\(ClockTime.duration(minutes: outlook.shortageMinutes))"
        return ("\(title): \(deadline(outlook.dueDate, now: now))まで", "余裕をみると、あと\(amount)必要")
    }

    static func remedy(_ remedy: DayDecision.Outlook.Remedy) -> (label: String, symbol: String) {
        switch remedy {
        case .prep: ("AIに下準備を頼む", "sparkles")
        case .move: ("急がない分を外す", "arrow.uturn.right")
        case .split: ("小さく分ける", "square.split.2x1")
        case .ask: ("締切を相談", "bubble.left")
        }
    }

    /// 共有シートへ渡す下書き。送る相手と文面は本人が決める。
    static func askDraft(title: String, outlook: DayDecision.Outlook, now: Date) -> String {
        let due = deadline(outlook.dueDate, now: now)
        guard outlook.outlook != .overdue else { return "「\(title)」（締切 \(due)）が遅れています。新しい期限か、範囲を相談させてください。" }
        return "「\(title)」（締切 \(due)）が間に合わない見込みです。期限を延ばすか、範囲を減らせるか相談させてください。"
    }

    static func prepDraft(title: String, actions: [String]) -> String {
        "次の作業を始めやすくなるように、調べものと下書きを用意してください。外部への送信や購入はしないでください。\n作業: \(title)\n"
            + actions.map { "・\($0)" }.joined(separator: "\n")
    }
}

/// 計画を組み直した前後の違いを1行にする。
enum PlanChange {
    static func line(from before: DayPlanDTO, to after: DayPlanDTO, now: Date, taskID: UUID? = nil) -> String {
        guard let previousBlocks = before.decision?.blocks, let blocks = after.decision?.blocks else { return "計画の変更は確認できません" }
        let old = previousBlocks.filter { taskID == nil || $0.taskId == taskID }
        let new = blocks.filter { taskID == nil || $0.taskId == taskID }
        let previous = first(old), current = first(new)
        let removed = previous.filter { current[$0.key] == nil }.values.sorted { $0.start < $1.start }
        if let piece = removed.first {
            if !new.contains(where: { $0.taskId == piece.taskId }),
               let day = after.spread?.first(where: { $0.taskId == piece.taskId })?.days.first(where: {
                   $0.date > after.date && (($0.actionCount ?? 0) > 0 || ($0.minutes ?? 0) > 0)
               }), let date = Timestamp.date(day: day.date, calendar: Timestamp.planCalendar) {
                let when = TaskMapping.dueText(date, now: now, calendar: Timestamp.planCalendar)
                return "「\(piece.title)」のタスクは\(when)に再開予定"
            }
            return "「\(piece.title)」\(removed.count > 1 ? "ほか\(removed.count - 1)つ" : "")は今日から外した"
        }
        if let added = current.values.filter({ previous[$0.actionId] == nil }).min(by: { $0.start < $1.start }) {
            return "「\(added.title)」を今日の計画に追加"
        }
        let kept = previous.values.sorted { $0.start < $1.start }.compactMap { piece in current[piece.actionId].map { (piece, $0) } }
        if let (_, moved) = kept.first(where: { abs($1.start - $0.start) >= 30 * 60_000 }) {
            return "「\(moved.title)」は\(ClockTime.text(moved.startDate))からに"
        }
        if let (_, cut) = kept.first(where: { $1.minutes < $0.minutes }) { return "「\(cut.title)」は\(cut.minutes)分に" }
        return "計画はそのまま"
    }

    private static func first(_ pieces: [DayDecision.Piece]) -> [UUID: DayDecision.Piece] {
        Dictionary(pieces.sorted { $0.start < $1.start }.map { ($0.actionId, $0) }) { first, _ in first }
    }
}
