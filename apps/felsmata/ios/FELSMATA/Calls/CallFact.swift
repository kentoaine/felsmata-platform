import Foundation

/// 通話を始めるときに渡す、本人の背景 1 件。サーバーは通話の資料に使うだけで、保存しない。
struct CallFact: Encodable, Equatable {
    enum Topic: String, Encodable, CaseIterable {
        case role, project, person, blocker, tool

        /// 計画の条件とタスクになる欄は、ここから送らない。
        var question: Introduction.Question {
            switch self {
            case .role: .role
            case .project: .projects
            case .person: .people
            case .blocker: .blockers
            case .tool: .tools
            }
        }
    }

    static let limit = 24
    static let textLimit = 200

    let topic: Topic
    let text: String

    /// 欄ごとに新しいものから順に取る。件数の多い欄だけで上限を埋めない。
    static func select(from facts: [PersonalFact]) -> [CallFact] {
        let ranked = Topic.allCases.enumerated().flatMap { column, topic in
            facts.filter { $0.question == topic.question }.sorted { $0.at > $1.at }
                .map { $0.body.trimmingCharacters(in: .whitespacesAndNewlines).clipped(toUTF16: textLimit) }
                .filter { !$0.isEmpty }
                .enumerated().map { (rank: $0, column: column, fact: CallFact(topic: topic, text: $1)) }
        }
        return ranked.sorted { ($0.rank, $0.column) < ($1.rank, $1.column) }.prefix(limit)
            .sorted { ($0.column, $0.rank) < ($1.column, $1.rank) }.map(\.fact)
    }
}

extension Store {
    /// AI との対話で選んだ基礎情報なので、「AI の利用」に同意しているあいだだけ渡す。
    var callFacts: [CallFact] {
        guard profile?.allowsAdditionalAI == true else { return [] }
        do {
            return CallFact.select(from: try memory.facts())
        } catch {
            Self.logger.error("call_facts_failed")
            return []
        }
    }
}
