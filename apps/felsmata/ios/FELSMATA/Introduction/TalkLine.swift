import Foundation

/// 対話の画面に順に出す、ひとまとまりの発言。
struct TalkLine: Equatable, Identifiable {
    enum Content: Equatable {
        case ask(String)
        case answers([Introduction.Item])
        /// 答えの抜けから足した問い。何番目かで見分ける。
        case followUp(Int, Introduction.FollowUp)
        /// 対話が終わってから見せる、用件の一覧。
        case tasks([Introduction.Item])
    }

    let question: Introduction.Question
    let content: Content

    var id: String {
        switch content {
        case .ask: question.rawValue
        case .answers: "\(question.rawValue)-answers"
        case .followUp(let number, _): "\(question.rawValue)-follow-\(number)"
        case .tasks: "\(question.rawValue)-list"
        }
    }

    var fromAgent: Bool {
        if case .answers = content { true } else { false }
    }

    /// 声は、問いと答えの 1 つ目だけ。件数が多い答えを読み上げて待たせない。
    var speech: Introduction.Speech? {
        switch content {
        case .ask: .question(question)
        case .answers(let items) where question != .tasks: items.first.map { .item($0.id, text: $0.text) }
        case .answers, .followUp, .tasks: nil
        }
    }
}

extension Introduction {
    var lines: [TalkLine] {
        let talk = turns.flatMap { turn -> [TalkLine] in
            let ask = TalkLine(question: turn.question, content: .ask(turn.ask))
            guard turn.state == .answered || !turn.items.isEmpty else { return [ask] }
            return [ask, TalkLine(question: turn.question, content: .answers(turn.items))]
        }
        let followUps = turns.flatMap { turn in
            turn.followUps.enumerated().map { TalkLine(question: turn.question, content: .followUp($0 + 1, $1)) }
        }
        return talk + followUps + (awaitsAgent || tasks.isEmpty ? [] : [TalkLine(question: .tasks, content: .tasks(tasks))])
    }
}
