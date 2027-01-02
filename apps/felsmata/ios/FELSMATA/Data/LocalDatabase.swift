import Foundation
import GRDB

/// このiPhoneの中だけに置く記録。健康の数値、通話の文字起こし、覚えたこと、電話に出たかどうか。
struct DailyMetrics: Codable, Equatable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "dailyMetrics"

    var day: String
    var sleepMinutes: Double?
    var deepMinutes: Double?
    var remMinutes: Double?
    var sleepStart: Date?
    var sleepEnd: Date?
    var hrv: Double?
    var restingHeartRate: Double?
    var respiratoryRate: Double?
    var freeMinutes: Double?
    var fixedMinutes: Double?
    var longestFreeMinutes: Double?
    var eventCount: Int?
    var lateEventCount: Int?
    var longestBusyMinutes: Double?
    var score: Int?
    var sleepScore: Int?
    var recoveryScore: Int?
    var scheduleScore: Int?
    var sleepSource: String?
    var hrvSource: String?
    var restingHeartRateSource: String?
    var recentHRV: [HRVSample] = []
    var comparableHRV: [Double] = []
    var sleepingHRV: Double?

    private enum CodingKeys: String, CodingKey {
        case day, sleepMinutes, deepMinutes, remMinutes, sleepStart, sleepEnd
        case hrv, restingHeartRate, respiratoryRate, freeMinutes, fixedMinutes, longestFreeMinutes
        case eventCount, lateEventCount, longestBusyMinutes, score, sleepScore, recoveryScore, scheduleScore
        case sleepSource, hrvSource, restingHeartRateSource
    }
}

extension DailyMetrics {
    var validSleepMinutes: Double? { sleepMinutes.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } }
    var validHRV: Double? { hrv.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } }
    var validHeartRate: Double? { restingHeartRate.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } }

    func hasSameSources(as other: Self) -> Bool {
        sleepSource == other.sleepSource && hrvSource == other.hrvSource && restingHeartRateSource == other.restingHeartRateSource
    }

    mutating func recordSources(_ sources: MetricSources) {
        if sources.sleep != "apple" || sleepSource?.hasPrefix("apple/") != true { sleepSource = sources.sleep }
        if sources.hrv != "apple" || hrvSource?.hasPrefix("apple/") != true { hrvSource = sources.hrv }
        if sources.hrv != "apple" {
            recentHRV = []
            comparableHRV = []
            sleepingHRV = nil
        }
        restingHeartRateSource = sources.restingHeartRate
    }

    mutating func record(_ estimate: ConditionEstimate) {
        score = estimate.score
        sleepScore = estimate.sleep.score
        recoveryScore = estimate.recovery.score
        scheduleScore = estimate.schedule.score
    }
}

struct TranscriptRecord: Codable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "transcript"

    var callId: String
    var at: Date
    var text: String
    var conversationId: String?
    var noted: [NotedItem]?
}

struct UnconfirmedAgreements: Codable, Equatable, Identifiable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "unconfirmedAgreements"
    let id: UUID
    let at: Date
    let titles: [String]
}

struct MemoryRecord: Codable, Equatable, FetchableRecord, MutablePersistableRecord {
    static let databaseTableName = "memory"

    var id: Int64?
    var at: Date
    var body: String
    var model: String
    var vector: Data
    var serverId: UUID?

    mutating func didInsert(_ inserted: InsertionSuccess) {
        id = inserted.rowID
    }
}

struct CallOutcome: Codable, Equatable, FetchableRecord, MutablePersistableRecord {
    enum Response: String, Codable { case answered, declined, timedOut, badTime }
    static let databaseTableName = "callOutcome"

    var id: Int64?
    var at: Date
    var kind: String
    var response: Response
    var place: PlaceLabel?

    static func migrateResponses(_ db: Database) throws {
        try db.alter(table: databaseTableName) { table in
            table.add(column: "response", .text).notNull().defaults(to: "timedOut")
        }
        try db.execute(sql: "UPDATE callOutcome SET place = NULL, response = CASE WHEN answered THEN 'answered' ELSE 'timedOut' END")
        try db.alter(table: databaseTableName) { $0.drop(column: "answered") }
    }

    mutating func didInsert(_ inserted: InsertionSuccess) {
        id = inserted.rowID
    }
}

extension LifeBlock: FetchableRecord, PersistableRecord {
    static let databaseTableName = "lifeSpan"
}

extension LifeRoutine: FetchableRecord, PersistableRecord {
    static let databaseTableName = "lifeRoutine"
}

final class LocalDatabase: Sendable {
    let queue: DatabaseQueue
    let owner: UUID?

    /// `path` が nil のときはメモリ上に作る（テストとプレビュー用）。
    init(path: String?, owner: UUID? = nil) throws {
        self.owner = owner
        queue = try path.map { try DatabaseQueue(path: $0) } ?? DatabaseQueue()
        try Self.migrator.migrate(queue)
    }

    static var migrator: DatabaseMigrator {
        var migrator = DatabaseMigrator()
        migrator.registerMigration("v1") { db in
            try db.create(table: DailyMetrics.databaseTableName) { table in
                table.primaryKey("day", .text)
                for column in ["sleepMinutes", "deepMinutes", "remMinutes", "hrv", "restingHeartRate", "respiratoryRate",
                               "freeMinutes", "fixedMinutes", "longestFreeMinutes"] {
                    table.column(column, .double)
                }
                table.column("sleepStart", .datetime)
                table.column("sleepEnd", .datetime)
                for column in ["eventCount", "score", "sleepScore", "recoveryScore", "scheduleScore"] {
                    table.column(column, .integer)
                }
            }
            try db.create(table: TranscriptRecord.databaseTableName) { table in
                table.column("callId", .text).notNull().primaryKey()
                table.column("at", .datetime).notNull()
                table.column("text", .text).notNull()
            }
            try db.create(table: MemoryRecord.databaseTableName) { table in
                table.autoIncrementedPrimaryKey("id")
                table.column("at", .datetime).notNull()
                table.column("body", .text).notNull().unique()
                table.column("model", .text).notNull()
                table.column("vector", .blob).notNull()
            }
            try db.create(table: CallOutcome.databaseTableName) { table in
                table.autoIncrementedPrimaryKey("id")
                table.column("at", .datetime).notNull()
                table.column("kind", .text).notNull()
                table.column("answered", .boolean).notNull()
                table.column("place", .text)
            }
        }
        migrator.registerMigration("v2") { db in
            try db.alter(table: TranscriptRecord.databaseTableName) { table in
                table.add(column: "conversationId", .text)
                table.add(column: "noted", .text)
            }
        }
        migrator.registerMigration("v3") { db in
            try db.alter(table: DailyMetrics.databaseTableName) { table in
                table.add(column: "lateEventCount", .integer)
                table.add(column: "longestBusyMinutes", .double)
            }
            // 余裕の目安の計算を変えたので、過去の日の点数は新しい計算で出し直す。
            try db.execute(sql: "UPDATE dailyMetrics SET score = NULL, sleepScore = NULL, recoveryScore = NULL, scheduleScore = NULL")
            // これまで通話の本人の発話をそのまま貯めていた。発話の写しは残さないので消す。
            // 本人が確かめて反映した記憶はサーバー（fm_memories）にあり、設定の画面から見て消せる。
            try MemoryRecord.deleteAll(db)
        }
        migrator.registerMigration("v4") { db in
            try db.create(table: LifeBlock.databaseTableName) { table in
                table.primaryKey("id", .blob)
                table.column("kind", .text).notNull()
                table.column("name", .text).notNull()
                table.column("blocksTasks", .boolean).notNull()
                table.column("blocksCalls", .boolean).notNull()
                table.column("schedule", .text).notNull()
            }
            try db.create(table: LifeRoutine.databaseTableName) { table in
                for column in ["breakfast", "lunch", "dinner", "prepMinutes"] {
                    table.column(column, .integer)
                }
            }
        }
        migrator.registerMigration("eventEnd") { db in
            try db.create(table: EventEnd.databaseTableName) { table in
                table.primaryKey("id", .text)
                table.column("at", .datetime).notNull()
                table.column("reply", .text)
                table.column("pendingTitle", .text)
            }
        }
        migrator.registerMigration("callPlaces") { db in
            try db.create(table: SavedPlace.databaseTableName) { table in
                table.primaryKey("id", .blob)
                table.column("latitude", .double).notNull()
                table.column("longitude", .double).notNull()
                table.column("label", .text).notNull()
            }
            try CallOutcome.migrateResponses(db)
        }
        migrator.registerMigration("eventLearning") { db in
            try db.alter(table: EventEnd.databaseTableName) { table in
                table.add(column: "excludedFromLearning", .boolean).notNull().defaults(to: false)
            }
        }
        migrator.registerMigration("planningPlaces") { db in try Self.migratePlanningPlaces(db) }
        migrator.registerMigration("metricSources") { db in
            try db.alter(table: DailyMetrics.databaseTableName) { table in
                table.add(column: "sleepSource", .text)
                table.add(column: "hrvSource", .text)
                table.add(column: "restingHeartRateSource", .text)
            }
        }
        migrator.registerMigration("memoryServerId") { db in
            try db.alter(table: MemoryRecord.databaseTableName) { $0.add(column: "serverId", .blob) }
        }
        migrator.registerMigration("unconfirmedAgreements") { db in
            try db.create(table: UnconfirmedAgreements.databaseTableName) { table in
                table.primaryKey("id", .blob)
                table.column("at", .datetime).notNull()
                table.column("titles", .text).notNull()
            }
        }
        migrator.registerMigration("localCallReview") { db in
            try db.create(table: LocalCallReview.databaseTableName) { table in
                table.primaryKey("id", .blob)
                table.column("at", .datetime).notNull()
                table.column("kind", .text).notNull()
                table.column("items", .text).notNull()
            }
        }
        migrator.registerMigration("unfinishedCallMarker") { db in
            try db.alter(table: TranscriptRecord.databaseTableName) { $0.add(column: "callBrainToken", .text) }
        }
        migrator.registerMigration("personalFact") { db in try PersonalFact.createTable(db) }
        migrator.registerMigration("introductionProgress") { db in try IntroductionProgress.createTable(db) }
        migrator.registerMigration("introductionHandoff") { db in try IntroductionProgress.addHandoff(db) }
        migrator.registerMigration("progressNote") { db in try ProgressNote.createTable(db) }
        migrator.registerMigration("pendingProgressEdit") { db in try PendingProgressEdit.createTable(db) }
        return migrator
    }
    static func migratePlanningPlaces(_ db: Database) throws {
        try db.alter(table: SavedPlace.databaseTableName) { $0.add(column: "name", .text) }
        try db.alter(table: LifeBlock.databaseTableName) { $0.add(column: "place", .text) }
    }

    static func onDevice(owner: UUID) throws -> LocalDatabase {
        let folder = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var url = folder.appending(path: "felsmata-\(owner.uuidString).sqlite")
        let database = try LocalDatabase(path: url.path, owner: owner)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        return database
    }

    func metrics(lastDays: Int = 370) throws -> [DailyMetrics] {
        try queue.read { db in
            try DailyMetrics.order(Column("day").desc).limit(lastDays).fetchAll(db).reversed()
        }
    }

    func save(_ metrics: [DailyMetrics]) throws {
        try queue.write { db in
            for row in metrics { try row.save(db) }
        }
    }

    func save(_ transcript: TranscriptRecord, callBrainToken: String? = nil) throws {
        try queue.write { db in
            try transcript.save(db)
            try TranscriptRecord.filter(key: transcript.callId).updateAll(db, Column("callBrainToken").set(to: callBrainToken))
        }
    }

    func callBrainToken(for callId: String) throws -> String? {
        try queue.read { db in
            try TranscriptRecord.filter(key: callId).select(Column("callBrainToken"), as: String.self).fetchOne(db)
        }
    }

    /// この端末に記録が残っている通話。新しい順。
    func transcripts(callIds: [UUID]? = nil) throws -> [TranscriptRecord] {
        try queue.read { db in
            var records = TranscriptRecord.order(Column("at").desc)
            if let callIds { records = records.filter(callIds.map(\.uuidString).contains(Column("callId"))) }
            return try records.fetchAll(db)
        }
    }

    func removeTranscript(callId: UUID) throws {
        _ = try queue.write { db in try TranscriptRecord.deleteOne(db, key: callId.uuidString) }
    }

    func refreshCallRecords(since date: Date) throws -> [UnconfirmedAgreements] {
        try queue.write { db in
            try TranscriptRecord.filter(Column("at") < date).deleteAll(db)
            try UnconfirmedAgreements.filter(Column("at") < date).deleteAll(db)
            try LocalCallReview.filter(Column("at") < date).deleteAll(db)
            return try UnconfirmedAgreements.order(Column("at").desc).fetchAll(db)
        }
    }

    func record(_ outcome: CallOutcome) throws -> CallOutcome {
        var row = outcome
        try queue.write { db in try row.save(db) }
        return row
    }

    func callOutcomes() throws -> [CallOutcome] {
        try queue.read { db in try CallOutcome.order(Column("at").desc).limit(400).fetchAll(db) }
    }

    func callTiming(now: Date = .now) throws -> CallTiming {
        try CallTiming(outcomes: callOutcomes(), notifications: EventEnd.history(in: self, now: now), now: now)
    }

    func clearCallTiming(now: Date = .now) throws {
        try queue.write { db in
            try CallOutcome.deleteAll(db)
            try EventEnd.filter(Column("at") <= now).updateAll(db, Column("reply").set(to: nil),
                                                                Column("excludedFromLearning").set(to: true))
        }
    }

    func lifeBlocks() throws -> [LifeBlock] {
        try queue.read { db in try LifeBlock.order(Column.rowID).fetchAll(db) }
    }

    func save(_ block: LifeBlock, replacing previous: UUID? = nil) throws {
        guard block.isValid else { throw LifeSettingsError.invalidSchedule }
        try queue.write { db in
            if let previous, previous != block.id { try LifeBlock.deleteOne(db, key: previous) }
            try block.save(db)
        }
    }

    func removeLifeBlock(id: UUID) throws {
        _ = try queue.write { db in try LifeBlock.deleteOne(db, key: id) }
    }

    func lifeRoutine() throws -> LifeRoutine {
        try queue.read { db in try LifeRoutine.fetchOne(db) ?? LifeRoutine() }
    }

    func save(_ routine: LifeRoutine) throws {
        guard routine.isValid else { throw LifeSettingsError.invalidRoutine }
        try queue.write { db in
            try LifeRoutine.deleteAll(db)
            if routine != LifeRoutine() { try routine.insert(db) }
        }
    }
    func eraseAll() throws {
        try queue.write { db in
            try DailyMetrics.deleteAll(db)
            try TranscriptRecord.deleteAll(db)
            try UnconfirmedAgreements.deleteAll(db)
            try LocalCallReview.deleteAll(db)
            try ProgressNote.deleteAll(db)
            try PendingProgressEdit.deleteAll(db)
            try MemoryRecord.deleteAll(db)
            try PersonalFact.deleteAll(db)
            try IntroductionProgress.deleteAll(db)
            try CallOutcome.deleteAll(db)
            try SavedPlace.deleteAll(db)
            try EventEnd.deleteAll(db)
            try LifeBlock.deleteAll(db)
            try LifeRoutine.deleteAll(db)
        }
    }
}

enum LifeSettingsError: Error { case invalidSchedule, invalidRoutine }
