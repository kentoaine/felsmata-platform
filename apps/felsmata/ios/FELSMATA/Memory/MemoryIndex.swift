import Accelerate
import Foundation
import GRDB
import NaturalLanguage

protocol TextEmbedder {
    var model: String { get }
    func vector(for text: String) -> [Float]?
}

/// iOS に入っている文脈つきの埋め込み。日本語のモデルが端末にあるときに使う。
struct ContextualEmbedder: TextEmbedder {
    let model = "nl-contextual-ja"
    private let embedding: NLContextualEmbedding

    init?() {
        guard let embedding = NLContextualEmbedding(language: .japanese), embedding.hasAvailableAssets,
              (try? embedding.load()) != nil else { return nil }
        self.embedding = embedding
    }

    static func requestAssets() async {
        guard let embedding = NLContextualEmbedding(language: .japanese), embedding.hasAvailableAssets == false else { return }
        _ = try? await embedding.requestAssets()
    }

    func vector(for text: String) -> [Float]? {
        guard let result = try? embedding.embeddingResult(for: text, language: .japanese) else { return nil }
        var sum = [Double](repeating: 0, count: embedding.dimension)
        var count = 0
        result.enumerateTokenVectors(in: text.startIndex..<text.endIndex) { vector, _ in
            sum = vDSP.add(sum, vector)
            count += 1
            return true
        }
        return count == 0 ? nil : Vectors.normalized(sum.map { Float($0) })
    }
}

/// 文字の 2 連なりを数えるだけの埋め込み。日本語のモデルが端末にまだ無いときに使う。
struct BigramEmbedder: TextEmbedder {
    let model = "bigram-256"

    func vector(for text: String) -> [Float]? {
        let characters = Array(text.lowercased().unicodeScalars.filter { !$0.properties.isWhitespace })
        guard characters.count >= 2 else { return nil }
        var counts = [Float](repeating: 0, count: 256)
        for index in 0..<(characters.count - 1) {
            let hash = (UInt64(characters[index].value) &* 1_000_003) ^ UInt64(characters[index + 1].value)
            counts[Int(hash % 256)] += 1
        }
        return Vectors.normalized(counts)
    }
}

enum Vectors {
    static func normalized(_ vector: [Float]) -> [Float] {
        let length = vDSP.sumOfSquares(vector).squareRoot()
        return length > 0 ? vDSP.divide(vector, length) : vector
    }

    static func data(_ vector: [Float]) -> Data {
        vector.withUnsafeBufferPointer { Data(buffer: $0) }
    }

    static func floats(_ data: Data) -> [Float] {
        data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    }
}

/// 通話で本人が話したことを、このiPhoneの中に意味で引ける形で置く。
struct MemoryIndex {
    let database: LocalDatabase
    let embedder: any TextEmbedder

    init(database: LocalDatabase, embedder: (any TextEmbedder)? = nil) {
        self.database = database
        self.embedder = embedder ?? ContextualEmbedder() ?? BigramEmbedder()
    }

    struct Change {
        var before: String?
        var after: String?
    }

    func remember(_ texts: [String] = [], changes: [Change] = [], at: Date = .now) throws {
        guard !texts.isEmpty || !changes.isEmpty else { return }
        func indexedText(_ text: String) -> String {
            String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
        }
        let previous = changes.compactMap(\.before).map(indexedText)
        let additions = texts.map(indexedText).filter { $0.count >= 8 } + changes.compactMap(\.after).map(indexedText)
        try database.queue.write { db in
            for body in previous {
                try MemoryRecord.filter(Column("body") == body).deleteAll(db)
            }
            for body in additions {
                guard let vector = embedder.vector(for: body),
                      try MemoryRecord.filter(Column("body") == body).fetchCount(db) == 0 else { continue }
                var record = MemoryRecord(at: at, body: body, model: embedder.model, vector: Vectors.data(vector))
                try record.insert(db)
            }
        }
    }

    /// 埋め込みの種類が変わったら、置いてある文を今の種類で作り直す。
    func reindex() throws {
        try database.queue.write { db in
            for var record in try MemoryRecord.filter(Column("model") != embedder.model).fetchAll(db) {
                guard let vector = embedder.vector(for: record.body) else { continue }
                record.model = embedder.model
                record.vector = Vectors.data(vector)
                try record.update(db)
            }
        }
    }

    func search(_ query: String, limit: Int = 6, minimumSimilarity: Float = 0.2) throws -> [String] {
        guard let target = embedder.vector(for: query) else { return [] }
        let records = try database.queue.read { db in
            try MemoryRecord.filter(Column("model") == embedder.model).fetchAll(db)
        }
        return records
            .map { (body: $0.body, similarity: vDSP.dot(target, Vectors.floats($0.vector))) }
            .filter { $0.similarity >= minimumSimilarity }
            .sorted { $0.similarity > $1.similarity }
            .prefix(limit)
            .map(\.body)
    }

    func all() throws -> [MemoryRecord] {
        try database.queue.read { db in try MemoryRecord.order(Column("at").desc).fetchAll(db) }
    }

    func forget(_ id: Int64) throws {
        _ = try database.queue.write { db in try MemoryRecord.deleteOne(db, key: id) }
    }
}
