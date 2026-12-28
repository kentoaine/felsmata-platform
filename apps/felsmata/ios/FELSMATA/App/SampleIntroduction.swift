#if DEBUG
import Foundation

/// 相手の AI の代役。始めてからの時間で、来る・1 問ずつ答える・終わる、と進む。
struct SampleIntroduction: Codable {
    private static let arrival: TimeInterval = 8
    private static let pace: TimeInterval = 5
    private static let saved = "sample.introduction"

    let id: UUID
    let connection: UUID
    let client: AgentKind
    let questions: [Introduction.Question]
    var startedAt = Date.now
    var answers: [String: Introduction.Item.Answer] = [:]
    var candidates: [String: UUID] = [:]

    private typealias Reply = (text: String, basis: Introduction.Item.Basis, evidence: String?)
    private struct Script {
        let ask: String
        var replies: [Reply] = []
        var projects: [String?] = []
        var followUps: [String] = []
    }

    private static func script(_ question: Introduction.Question) -> Script {
        switch question {
        case .role: Script(ask: "この人は、ふだん何をしている人？", replies: [("大学で研究をしている", .userSaid, "研究室の話をよくしている")])
        case .projects: Script(ask: "いま関わっているプロジェクトを全部あげると？", replies: [
            ("共同研究の図をまとめている", .userSaid, nil), ("短い動画を作っている", .inferred, "編集の相談が続いている")])
        case .people: Script(ask: "それぞれで誰と関わっている？", replies: [("共同研究の相手に、図の案を返す", .userSaid, nil)])
        case .tasks: Script(ask: "やることを、プロジェクトごとにあげると？", replies: [
            ("図の配色をそろえる", .userSaid, nil), ("レポートを書く", .userSaid, "金曜が締切と話していた"),
            ("佐藤さんに図の感想を聞く", .userSaid, nil), ("動画の字幕を入れる", .inferred, "編集の相談が続いている"),
            ("部屋の予約を確かめる", .userSaid, nil)],
                            projects: ["共同研究", "授業", "共同研究", "短い動画", nil],
                            followUps: ["「動画の字幕を入れる」の締切は分かる？", "ここまでに出ていない用件は？"])
        case .routine: Script(ask: "毎週きまっている予定は？", replies: [("水曜の午後はゼミ", .userSaid, nil)])
        case .rhythm: Script(ask: "集中しやすい時間帯と場所は？", replies: [("朝は文章が進みやすい", .inferred, "朝に原稿の相談が多い")])
        case .blockers: Script(ask: "止まっている用件と、その理由は？")
        case .tools: Script(ask: "どの作業に、どの道具を使っている？", replies: [("図は表計算とスライドで作る", .userSaid, nil)])
        }
    }

    func session(at now: Date = .now) -> Introduction {
        let elapsed = now.timeIntervalSince(startedAt) - Self.arrival
        let steps = questions.count + questions.reduce(0) { $0 + Self.script($1).followUps.count }
        let answered = min(steps, max(0, Int(elapsed / Self.pace)))
        let turns = elapsed < 0 ? [] : questions.prefix(answered + 1).enumerated().map { index, question in
            turn(question, answered: index < answered, followUps: answered - questions.count)
        }
        var session = Introduction(id: id, phase: .waiting, expiresAt: startedAt.addingTimeInterval(86_400), client: client,
                                   sourceLabel: client.name, speechEnabled: true, turns: turns)
        if elapsed >= 0 { session.phase = answered < steps ? .talking : session.items.contains { $0.answer == .pending } ? .review : .done }
        return session
    }

    private func turn(_ question: Introduction.Question, answered: Bool, followUps: Int) -> Introduction.Turn {
        let script = Self.script(question)
        let friday = Timestamp.planCalendar.nextDate(after: startedAt, matching: DateComponents(hour: 17, weekday: 6), matchingPolicy: .nextTime)
        let items = script.replies.enumerated().map { index, reply in
            let key = "\(id)-\(question.rawValue)-\(index)"
            return Introduction.Item(id: UUID(derivedFrom: key), text: reply.text, basis: reply.basis, evidence: reply.evidence,
                                     dueOn: question == .tasks && index == 1 ? friday.map { Timestamp.planDay($0) } : nil,
                                     answer: answers[key] ?? .pending, masked: false, createdTask: candidates[key],
                                     project: script.projects.indices.contains(index) ? script.projects[index] : nil)
        }
        let asked = followUps < 0 ? [] : script.followUps.prefix(followUps + 1).enumerated().map { index, ask in
            Introduction.FollowUp(ask: ask, state: index < followUps ? .answered : .asked)
        }
        return .init(question: question, ask: script.ask, state: answered ? .answered : .asked, items: answered ? items : [], followUps: asked)
    }

    mutating func answer(_ body: Data, tasks: inout SampleTasks) throws {
        struct Input: Decodable { let item: UUID; let accept: Bool; let text: String? }
        let input = try APIClient.decoder.decode(Input.self, from: body)
        for turn in session().turns {
            for (index, item) in turn.items.enumerated() where item.id == input.item && item.answer == .pending {
                answers["\(id)-\(turn.question.rawValue)-\(index)"] = input.accept ? .accepted : .declined
                if !input.accept, let row = tasks.rows.firstIndex(where: { $0.id == item.createdTask }) { tasks.remove(at: row) }
            }
        }
    }

    /// 相手が話し終えたら、見送っていない用件を候補にする。
    mutating func propose(to tasks: inout SampleTasks) {
        let session = session()
        guard !session.awaitsAgent else { return }
        for turn in session.turns where turn.question == .tasks {
            for (index, item) in turn.items.enumerated() where item.answer == .pending && item.createdTask == nil {
                let due = item.dueOn.flatMap { Timestamp.date(day: $0, calendar: Timestamp.planCalendar) }
                candidates["\(id)-\(turn.question.rawValue)-\(index)"] = tasks.create(
                    NewTaskInput(title: item.text, dueAt: due?.addingTimeInterval(86_340), status: "inbox", source: "mcp"), project: item.project).id
            }
        }
    }

    static func link(for connection: UUID) -> AgentLink {
        AgentLink(connectionId: connection, url: "https://sample.invalid/mcp?k=fma_" + String(repeating: "s", count: 43),
                  expiresAt: .now.addingTimeInterval(900))
    }

    static func speech(for request: URLRequest) throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                                                    headerFields: ["Content-Type": "audio/mpeg"]) else { throw APIClient.Failure.offline }
        return (tone(for: request.httpBody ?? Data()), response)
    }

    /// 声の代わりの、短い音。続けて鳴ることと、消音で止まることを確かめる。
    private static func tone(for body: Data) -> Data {
        let rate = 16_000
        let high = String(decoding: body, as: UTF8.self).contains("question")
        let samples = (0..<rate).map { index -> Int16 in
            let time = Double(index) / Double(rate)
            return Int16(sin(time * .pi * (high ? 1046 : 784)) * 5000 * sin(time * .pi))
        }
        let sound = samples.withUnsafeBufferPointer { Data(buffer: $0) }
        func field(_ value: Int, _ bytes: Int) -> Data { Data((0..<bytes).map { UInt8((value >> ($0 * 8)) & 0xFF) }) }
        let parts: [Data] = [Data("RIFF".utf8), field(36 + sound.count, 4), Data("WAVEfmt ".utf8), field(16, 4), field(1, 2), field(1, 2),
                             field(rate, 4), field(rate * 2, 4), field(2, 2), field(16, 2), Data("data".utf8), field(sound.count, 4), sound]
        return Data(parts.joined())
    }

    // MARK: - 終了して開き直す確認（`-sampleKeep`）

    static func restored() -> SampleIntroduction? {
        guard SampleData.keeps, let data = UserDefaults.standard.data(forKey: saved) else { return nil }
        return try? JSONDecoder().decode(SampleIntroduction.self, from: data)
    }

    static func keep(_ introduction: SampleIntroduction?) {
        guard SampleData.keeps else { return }
        UserDefaults.standard.set(introduction.flatMap { try? JSONEncoder().encode($0) }, forKey: saved)
    }
}
#endif
