import Foundation

/// 対話の画面に順に出す、吹き出し 1 つ。
struct TalkLine: Equatable, Identifiable {
    enum Content: Equatable {
        case ask(String)
        case unknown
        case item(Introduction.Item)
    }

    let question: Introduction.Question
    let content: Content
    /// 相手の答えの 1 つ目。ここにだけ、だれの答えかを書く。
    var leads = false

    var id: String {
        switch content {
        case .ask: question.rawValue
        case .unknown: "\(question.rawValue)-unknown"
        case .item(let item): item.id.uuidString
        }
    }

    var fromAgent: Bool {
        if case .ask = content { false } else { true }
    }

    var speech: Introduction.Speech? {
        switch content {
        case .ask: .question(question)
        case .unknown: nil
        case .item(let item): .item(item.id, text: item.text)
        }
    }
}

extension Introduction {
    var lines: [TalkLine] {
        turns.flatMap { turn in
            let answers: [TalkLine.Content] = turn.state == .answered && turn.items.isEmpty ? [.unknown] : turn.items.map { .item($0) }
            return ([.ask(turn.ask)] + answers).enumerated().map { TalkLine(question: turn.question, content: $1, leads: $0 == 1) }
        }
    }
}
