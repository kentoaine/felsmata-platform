import Foundation
import GRDB

/// いつもの AI との対話で、この人が選んだ基礎情報。このiPhoneの外へは送らず、通話や計画の検索にも混ぜない。
struct PersonalFact: Codable, Equatable, Identifiable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "personalFact"

    let id: UUID
    let question: Introduction.Question
    let body: String
    let basis: Introduction.Item.Basis
    let dueOn: String?
    let source: AgentKind
    let at: Date
    var model: String
    var vector: Data

    static func createTable(_ db: Database) throws {
        try db.create(table: databaseTableName) { table in
            table.primaryKey("id", .blob)
            for column in ["question", "body", "basis", "source", "model"] { table.column(column, .text).notNull() }
            table.column("dueOn", .text)
            table.column("at", .datetime).notNull()
            table.column("vector", .blob).notNull()
            table.uniqueKey(["question", "body"])
        }
    }
}

extension MemoryIndex {
    /// 同じ欄に同じ文があれば、前の 1 件のままにする。
    func keep(_ item: Introduction.Item, for question: Introduction.Question, from source: AgentKind, at: Date = .now) throws {
        let (model, vector) = embedding(of: item.text)
        let fact = PersonalFact(id: item.id, question: question, body: item.text, basis: item.basis, dueOn: item.dueOn,
                                source: source, at: at, model: model, vector: Vectors.data(vector))
        try database.queue.write { db in try fact.insert(db, onConflict: .ignore) }
    }

    func facts() throws -> [PersonalFact] {
        let all = try database.queue.read { db in try PersonalFact.order(Column("at"), Column.rowID).fetchAll(db) }
        return Introduction.Question.allCases.flatMap { question in all.filter { $0.question == question } }
    }

    /// まだ何も残っていない欄。質問表の順。
    func missingQuestions() throws -> [Introduction.Question] {
        let filled = Set(try facts().map(\.question))
        return Introduction.Question.allCases.filter { !filled.contains($0) }
    }

    func forgetFact(_ id: UUID) throws {
        _ = try database.queue.write { db in try PersonalFact.deleteOne(db, key: id) }
    }

    func reindexFacts() throws {
        try database.queue.write { db in
            for var fact in try PersonalFact.filter(Column("model") != embedder.model).fetchAll(db) {
                guard let vector = embedder.vector(for: fact.body) else { continue }
                fact.model = embedder.model
                fact.vector = Vectors.data(vector)
                try fact.update(db)
            }
        }
    }

    private func embedding(of text: String) -> (model: String, vector: [Float]) {
        if let vector = embedder.vector(for: text) { return (embedder.model, vector) }
        let fallback = BigramEmbedder()
        return (fallback.model, fallback.vector(for: text) ?? [])
    }
}
