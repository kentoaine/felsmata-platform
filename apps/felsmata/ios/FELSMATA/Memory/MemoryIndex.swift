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

    struct Pair: Hashable {
        let first: Unicode.Scalar
        let second: Unicode.Scalar

        var isKanjiPair: Bool { first.properties.isIdeographic && second.properties.isIdeographic }
    }

    static func pairs(in text: String) -> [Pair] {
        let characters = Array(text.lowercased().unicodeScalars.filter { !$0.properties.isWhitespace })
        return zip(characters, characters.dropFirst()).map { Pair(first: $0, second: $1) }
    }

    func vector(for text: String) -> [Float]? {
        let pairs = Self.pairs(in: text)
        guard !pairs.isEmpty else { return nil }
        var counts = [Float](repeating: 0, count: 256)
        for pair in pairs {
            let hash = (UInt64(pair.first.value) &* 1_000_003) ^ UInt64(pair.second.value)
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
        var beforeID: UUID?
    }

    private static func indexedText(_ text: String) -> String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
    }

    func identify(_ memories: [MemoryDTO]) throws {
        let groups = Dictionary(grouping: memories.filter { $0.kind == "long" }) { Self.indexedText($0.body) }
        guard !groups.isEmpty else { return }
        try database.queue.write { db in
            for record in try MemoryRecord.filter(Column("serverId") == nil).fetchAll(db) {
                guard let matches = groups[record.body], matches.count == 1, let id = record.id else { continue }
                try MemoryRecord.filter(key: id).updateAll(db, Column("serverId").set(to: matches[0].id))
            }
        }
    }

    func remember(_ texts: [String] = [], changes: [Change] = [], at: Date = .now) throws {
        guard !texts.isEmpty || !changes.isEmpty else { return }
        let additions = texts.map(Self.indexedText).filter { $0.count >= 8 } + changes.compactMap(\.after).map(Self.indexedText)
        try database.queue.write { db in
            for change in changes {
                guard let before = change.before else { continue }
                let matches = Column("body") == Self.indexedText(before)
                if let id = change.beforeID {
                    let removed = try MemoryRecord.filter(Column("serverId") == id).deleteAll(db)
                    if removed == 0 {
                        try MemoryRecord.filter(Column("serverId") == nil && matches).deleteAll(db)
                    }
                } else {
                    try MemoryRecord.filter(matches).deleteAll(db)
                }
            }
            for body in additions {
                guard try MemoryRecord.filter(Column("body") == body).fetchCount(db) == 0 else { continue }
                let preferred = embedder.vector(for: body)
                let fallback = BigramEmbedder()
                guard let vector = preferred ?? fallback.vector(for: body) else { continue }
                let model = preferred == nil ? fallback.model : embedder.model
                var record = MemoryRecord(at: at, body: body, model: model, vector: Vectors.data(vector))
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
        try reindexFacts()
    }

    func search(_ query: String, topics: [String] = [], limit: Int = 6, minimumSimilarity: Float = 0.2,
                now: Date = .now) throws -> [String] {
        guard limit > 0 else { return [] }
        var seen = Set<String>()
        let phrases = ([query] + topics).filter { Self.searchable($0) && seen.insert($0).inserted }
        guard !phrases.isEmpty else { return [] }
        let records = try all()
        guard !records.isEmpty else { return [] }
        let combinedQuery = String(phrases.joined(separator: "、").prefix(300))
        let target = embedder.vector(for: combinedQuery)
        return Self.ranked(records, phrases: phrases, target: target, model: embedder.model,
                           minimumSimilarity: minimumSimilarity, now: now).prefix(limit).map(\.body)
    }

    private static let healthTerms = /体調|病|薬|診断|治療|症状|通院|健康|血圧|血糖|心拍|脈拍|体温|睡眠|疲労|疲れ|発熱|頭痛|休息|生理|月経|hrv|bpm|medication|illness/

    static func searchable(_ text: String) -> Bool {
        let key = text.precomposedStringWithCompatibilityMapping.lowercased().filter { !$0.isWhitespace }
        return !key.isEmpty && !key.contains(healthTerms)
    }

    private static func textMatch(_ term: Set<BigramEmbedder.Pair>, _ body: Set<BigramEmbedder.Pair>) -> Float {
        let common = term.intersection(body)
        guard !common.isEmpty else { return 0 }
        let length = min(term.count, body.count)
        guard common.count > 1 || length == 1 || common.contains(where: \.isKanjiPair) else { return 0 }
        let matches = Float(common.count)
        let coverage = matches / Float(length)
        let strength = matches / (matches + 2)
        return (coverage + strength) / 2
    }

    static func ranked(_ records: [MemoryRecord], phrases: [String], target: [Float]?, model: String,
                       minimumSimilarity: Float, now: Date) -> [MemoryRecord] {
        func pairs(_ text: String) -> Set<BigramEmbedder.Pair> {
            Set(BigramEmbedder.pairs(in: text.precomposedStringWithCompatibilityMapping))
        }
        let terms = phrases.map(pairs).filter { !$0.isEmpty }
        let requiresExactPair = model == BigramEmbedder().model
        return records.compactMap { record -> (record: MemoryRecord, score: Float)? in
            guard searchable(record.body) else { return nil }
            let body = pairs(record.body)
            guard !body.isEmpty else { return nil }
            let overlap = terms.lazy.map { textMatch($0, body) }.max() ?? 0
            guard !requiresExactPair || overlap > 0 else { return nil }
            var relevance = overlap
            if let target, !target.isEmpty, record.model == model, record.vector.count == target.count * MemoryLayout<Float>.size {
                let similarity = vDSP.dot(target, Vectors.floats(record.vector))
                if similarity.isFinite { relevance = (2 * overlap + max(0, similarity)) / 3 }
            }
            guard relevance > 0, relevance >= minimumSimilarity else { return nil }
            let days = max(0, now.timeIntervalSince(record.at)) / 86_400
            let freshness = Float(0.08 / (1 + days / 30))
            return (record, relevance * (1 + freshness))
        }.sorted {
            if $0.score != $1.score { return $0.score > $1.score }
            return ($0.record.id ?? 0) < ($1.record.id ?? 0)
        }.map(\.record)
    }

    func all() throws -> [MemoryRecord] {
        try database.queue.read { db in try MemoryRecord.order(Column("at").desc).fetchAll(db) }
    }

    func forget(_ id: Int64) throws {
        _ = try database.queue.write { db in try MemoryRecord.deleteOne(db, key: id) }
    }
}
