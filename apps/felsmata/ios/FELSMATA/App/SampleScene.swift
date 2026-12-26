#if DEBUG
import Foundation

/// ホームの見た目を確かめる場面。起動引数 `-sampleData -sampleScene <場面>` で選ぶ。
enum SampleScene: String, CaseIterable {
    case usual, short, norecord, night, tired, long, firstPlan

    static func requested(_ arguments: [String]) -> SampleScene? {
        guard let flag = arguments.firstIndex(of: "-sampleScene"), arguments.indices.contains(flag + 1) else { return nil }
        return SampleScene(rawValue: arguments[flag + 1])
    }

    private var minutes: Int {
        switch self {
        case .usual, .short, .firstPlan: 9 * 60 + 30
        case .norecord: 10 * 60
        case .long: 13 * 60
        case .tired: 14 * 60
        case .night: 21 * 60 + 30
        }
    }

    func now(on day: Date = .now) -> Date {
        Timestamp.planCalendar.startOfDay(for: day).addingTimeInterval(TimeInterval(minutes * 60))
    }

    func events(now: Date) -> [BusyInterval] {
        guard self != .night else { return [] }
        let day = Timestamp.planCalendar.startOfDay(for: now)
        func at(_ hour: Double) -> Date { day.addingTimeInterval(hour * 3600) }
        return [BusyInterval(start: at(10.75), end: at(12.25), title: "講義"),
                BusyInterval(start: at(16), end: at(17), title: "チームMTG")]
    }

    func metrics(now: Date, days: Int) -> [DailyMetrics] {
        var rows = SampleData.metrics(now: now, days: days, calendar: Timestamp.planCalendar)
        guard let last = rows.indices.last else { return rows }
        rows[last].sleepMinutes = 400
        if self == .short { rows[last].sleepMinutes = 270 }
        if self == .norecord { rows[last] = DailyMetrics(day: rows[last].day) }
        return rows
    }

    /// 締切と下準備を場面に合わせる。
    func arrange(_ rows: inout [TaskDTO], now: Date) {
        let tomorrow = Timestamp.planCalendar.startOfDay(for: now).addingTimeInterval(86_400 + 17 * 3600)
        rows[0].plannedAt = nil
        rows[0].dueAt = self == .night ? tomorrow : tomorrow.addingTimeInterval(2 * 86_400)
        rows[1].dueAt = tomorrow.addingTimeInterval(self == .short ? 0 : 3 * 86_400)
        if self == .firstPlan {
            rows[0].brief = TaskBrief(statement: "実験の流れを発表用にまとめる。", deliverable: "共有用の発表資料",
                                      assumptions: ["初めて聞く人向けに、スライドは5枚にする"])
            rows[0].fmTaskNodes?[2].needs = ["ノートPC", "先生の返信"]
            rows[1].brief = TaskBrief(statement: "実験結果と考察を提出できる形にする。", deliverable: "図入りのレポート", assumptions: [])
            rows[1].fmTaskNodes?[0].prepRequested = true
            rows[1].fmTaskNodes?[0].prepStatus = "requested"
            rows[1].fmTaskNodes?[1].prepRequested = true
            rows[1].fmTaskNodes?[1].prepStatus = "received"
            rows[1].fmTaskNodes?[2].prepStatus = "returned"
            rows[1].fmTaskNodes?[2].preparation = Preparation(summary: "表には単位を、図には番号と短い説明を添える。")
        }
        if self == .long {
            rows[0].title = "模擬試験"
            rows[0].fmTaskNodes = [TaskNode(id: UUID(), title: "通しで解く", isAction: true, position: 0, minutes: 90, splittable: false)]
            rows[0].preparation = Preparation(summary: "出題の範囲と配点を1枚にまとめました。")
        }
        guard self == .usual, let first = rows[0].fmTaskNodes?.firstIndex(where: { $0.isAction && !$0.done }),
              let link = URL(string: "https://example.com/") else { return }
        rows[0].fmTaskNodes?[first].preparation = Preparation(
            summary: "昨年の発表は「背景・方法・結果」の3部構成でした。", links: [link],
            session: WorkSession(title: "発表の下調べ", url: "https://example.com/session", command: "claude --resume sample"))
    }
}

/// 場面ごとの計画を作る小さな代役。本物の配置はサーバーが行う。
struct SamplePlanner {
    struct Input: Decodable {
        struct Declined: Decodable { let actionId: UUID; let until: Date }
        let now: Date
        let events: [FutureBusyInterval]
        let rest: RestLevel?
        let tiredAt: Date?
        let lighterUntil: Date?
        let declined: [Declined]?
    }

    static let question = "sample-question"
    private static let sizes: [String: (minutes: Int, need: Int)] = [
        "スライドの見出しを3つ書く": (25, 2), "各ページに要点を書き込む": (50, 3), "全体を読み返す": (20, 1),
        "データを表にする": (40, 2), "考察を書く": (50, 3), "体裁を整える": (20, 1), "返信を送る": (10, 1),
    ]

    let scene: SampleScene
    var answered = false

    func decide(_ rows: [TaskDTO], input: Input, windDown: Date) -> DayDecision {
        let now = input.now
        let tired = input.tiredAt.map { now < $0.addingTimeInterval(90 * 60) } == true
        let light = input.lighterUntil.map { $0 > now } == true
        let bands = bands(input, tired: tired, bedtime: windDown.addingTimeInterval(3600))
        let declined = Set((input.declined ?? []).filter { $0.until > now }.map(\.actionId))
        var decision = DayDecision(bands: bands, restKnown: input.rest != .unknown, limitMinutes: input.rest == .usual ? 300 : 230)
        var cursor = tired ? now.addingTimeInterval(15 * 60) : now
        let urgent = scene == .short ? 1 : 0
        let open = rows.filter { $0.status == "open" }
        for task in (open.dropFirst(urgent).prefix(1) + open.enumerated().filter { $0.offset != urgent }.map(\.element)) {
            if let at = task.plannedAt, Timestamp.planDay(at) > Timestamp.planDay(now) { continue }
            for action in TaskTree(task.fmTaskNodes ?? []).actions where !action.done {
                if declined.contains(action.id) { break }
                let size = Self.sizes[action.title] ?? (25, 1)
                let level = bands.last { $0.start <= cursor.timeIntervalSince1970 * 1000 }?.band ?? 1
                let longest = light || size.need > level + 1 ? 10 : size.need == level + 1 ? 25 : 50
                let remaining = action.sampleRemaining(minutes: action.minutes ?? size.minutes)
                let minutes = action.splittable == false ? remaining : min(remaining, longest)
                let start = fit(cursor, minutes: minutes, events: input.events)
                guard start.addingTimeInterval(Double(minutes) * 60) <= windDown else { break }
                let first = decision.blocks.isEmpty
                decision.blocks.append(.init(
                    actionId: action.id, taskId: task.id, title: action.title, start: start.timeIntervalSince1970 * 1000,
                    end: start.timeIntervalSince1970 * 1000 + Double(minutes) * 60_000, part: .init(more: minutes < remaining),
                    need: size.need, reasons: first ? reasons(task, minutes: minutes, input: input) : [], starter: minutes == 10 && remaining > 10))
                cursor = start.addingTimeInterval(Double(minutes + (size.need > level ? 10 : 5)) * 60)
                if minutes < remaining { break }
            }
        }
        if let first = decision.blocks.first {
            decision.next = first.startDate <= now.addingTimeInterval(NowCard.startLead) ? .start(first) : .wait(first)
        } else {
            decision.next = .clear
        }
        if let until = input.tiredAt?.addingTimeInterval(15 * 60), until > now { decision.next = .rest(until: until) }
        decision.outlooks = outlooks(open, declined: declined, urgent: urgent)
        if scene == .firstPlan, let risk = decision.outlooks.first, risk.shortageMinutes > 0 {
            decision.alternatives = [
                .init(taskId: risk.taskId, kind: .earlier, resolves: true, shortageAfter: 0, minutesToday: risk.shortageMinutes),
                .init(taskId: risk.taskId, kind: .place, resolves: false, shortageAfter: 10, minutesToday: 30, toPlace: "図書館"),
                .init(taskId: risk.taskId, kind: .move, resolves: true, shortageAfter: 0),
            ]
        }
        if scene == .norecord, !answered {
            decision.question = .init(id: Self.question, text: "「講義」は毎週ある？", options: [
                .init(id: "weekly", label: "毎週ある", outcome: "来週から、この時間に作業を置かない"),
                .init(id: "once", label: "今週だけ", outcome: "来週はこの時間も使う"),
            ], topic: .context, contact: true, expiresAt: windDown.timeIntervalSince1970 * 1000)
        }
        return decision
    }

    private func reasons(_ task: TaskDTO, minutes: Int, input: Input) -> [DayDecision.Reason] {
        if minutes == 10, scene == .night { return [.init(kind: .dueSoon, dueAt: task.dueAt.map { $0.timeIntervalSince1970 * 1000 }), .init(kind: .starter)] }
        if input.rest == .unknown { return [.init(kind: .unknownRest)] }
        if scene == .short { return [.init(kind: .dueSoon, dueAt: task.dueAt.map { $0.timeIntervalSince1970 * 1000 }), .init(kind: .shortRest)] }
        return [.init(kind: .fitsGap, minutes: scene == .long ? 120 : 65), .init(kind: .suitsTime)]
    }

    private func outlooks(_ open: [TaskDTO], declined: Set<UUID>, urgent: Int) -> [DayDecision.Outlook] {
        guard scene == .short || scene == .night || scene == .firstPlan, open.indices.contains(urgent),
              let due = open[urgent].dueAt else { return [] }
        let freed = open.enumerated().filter { $0.offset != urgent }.flatMap { $0.element.fmTaskNodes ?? [] }
            .filter { declined.contains($0.id) }.reduce(0) { $0 + (Self.sizes[$1.title]?.minutes ?? 0) }
        let shortage = max(0, 40 - freed)
        return [.init(taskId: open[urgent].id, dueAt: due.timeIntervalSince1970 * 1000, outlook: shortage > 0 ? .short : .tight,
                      shortageMinutes: shortage, remedies: scene == .short && freed == 0 ? [.move, .ask] : [.prep, .ask])]
    }

    private func bands(_ input: Input, tired: Bool, bedtime: Date) -> [DayDecision.Span] {
        let day = Timestamp.planCalendar.startOfDay(for: input.now)
        let levels: [(from: Double, band: Int)] = switch input.rest {
        case .short, .veryShort: [(7, 1), (9, 2), (12, 1), (15, 2), (19, 1), (23, 0)]
        case .unknown: [(7, 1), (8, 2), (12, 1), (15, 2), (19, 1), (23, 0)]
        default: [(7, 2), (8, 3), (12, 2), (19, 1), (21.5, 0)]
        }
        var points = levels.map { (at: day.addingTimeInterval($0.from * 3600), band: $0.band) }
        if tired, let at = input.tiredAt {
            let until = at.addingTimeInterval(90 * 60)
            let after = points.last { $0.at <= until }?.band ?? 1
            points = points.filter { $0.at < at || $0.at > until } + [(at: at, band: 1), (at: until, band: after)]
            points.sort { $0.at < $1.at }
        }
        let ends = points.dropFirst().map(\.at) + [bedtime]
        return zip(points, ends).map { .init(start: $0.at.timeIntervalSince1970 * 1000, end: $1.timeIntervalSince1970 * 1000, band: $0.band) }
    }

    private func fit(_ from: Date, minutes: Int, events: [FutureBusyInterval]) -> Date {
        var start = from
        for event in events.sorted(by: { $0.start < $1.start })
        where start.addingTimeInterval(Double(minutes + 5) * 60) > event.start && start < event.end.addingTimeInterval(10 * 60) {
            start = event.end.addingTimeInterval(10 * 60)
        }
        return start
    }
}
#endif
