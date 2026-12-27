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

    private typealias Reply = (text: String, basis: Introduction.Item.Basis, evidence: String?)

    private static func script(_ question: Introduction.Question) -> (ask: String, replies: [Reply]) {
        switch question {
        case .role: ("この人は、ふだん何をしている人？", [("大学で研究をしている", .userSaid, "研究室の話をよくしている")])
        case .projects: ("いま進めていることは？", [("共同研究の図をまとめている", .userSaid, nil), ("短い動画を作っている", .inferred, "編集の相談が続いている")])
        case .tasks: ("近いうちにやることと、締切は？", [("レポートを書く", .userSaid, "金曜が締切と話していた"), ("佐藤さんに図の感想を聞く", .userSaid, nil)])
        case .routine: ("毎週きまっている予定は？", [("水曜の午後はゼミ", .userSaid, nil)])
        case .rhythm: ("集中しやすい時間帯や場所、進め方の好みは？", [("朝は文章が進みやすい", .inferred, "朝に原稿の相談が多い")])
        case .blockers: ("後回しになりがちなのは、どんなこと？", [])
        case .tools: ("よく使う道具は？", [("表計算とスライドをよく使う", .userSaid, nil)])
        }
    }

    func session(at now: Date = .now) -> Introduction {
        let elapsed = now.timeIntervalSince(startedAt) - Self.arrival
        let answered = min(questions.count, max(0, Int(elapsed / Self.pace)))
        let turns = elapsed < 0 ? [] : questions.prefix(answered + 1).enumerated().map { index, question in
            turn(question, answered: index < answered)
        }
        var session = Introduction(id: id, phase: .waiting, expiresAt: startedAt.addingTimeInterval(86_400), client: client,
                                   sourceLabel: client.name, speechEnabled: true, turns: turns)
        if elapsed >= 0 { session.phase = answered < questions.count ? .talking : session.pending.isEmpty ? .done : .review }
        return session
    }

    private func turn(_ question: Introduction.Question, answered: Bool) -> Introduction.Turn {
        let script = Self.script(question)
        let friday = Timestamp.planCalendar.nextDate(after: startedAt, matching: DateComponents(hour: 17, weekday: 6), matchingPolicy: .nextTime)
        let items = script.replies.enumerated().map { index, reply in
            let key = "\(id)-\(question.rawValue)-\(index)"
            return Introduction.Item(id: UUID(derivedFrom: key), text: reply.text, basis: reply.basis, evidence: reply.evidence,
                                     dueOn: question == .tasks && index == 0 ? friday.map { Timestamp.planDay($0) } : nil,
                                     answer: answers[key] ?? .pending, masked: false, createdTask: nil)
        }
        return .init(question: question, ask: script.ask, state: answered ? .answered : .asked, items: answered ? items : [])
    }

    mutating func answer(_ body: Data, tasks: inout SampleTasks) throws {
        struct Input: Decodable { let item: UUID; let accept: Bool; let text: String? }
        let input = try APIClient.decoder.decode(Input.self, from: body)
        for turn in session().turns {
            for (index, item) in turn.items.enumerated() where item.id == input.item && item.answer == .pending {
                answers["\(id)-\(turn.question.rawValue)-\(index)"] = input.accept ? .accepted : .declined
                guard input.accept, turn.question == .tasks else { continue }
                let due = item.dueOn.flatMap { Timestamp.date(day: $0, calendar: Timestamp.planCalendar) }
                _ = tasks.create(NewTaskInput(title: input.text ?? item.text, dueAt: due?.addingTimeInterval(86_340), source: "mcp"))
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
