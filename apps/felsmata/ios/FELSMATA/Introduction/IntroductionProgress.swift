import Foundation
import GRDB

/// 進行中の対話。Mac で貼るあいだはアプリを離れるので、終了されても同じ画面に戻れるように残す。
struct IntroductionProgress: Codable, Equatable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "introductionProgress"

    let introduction: UUID
    let connection: UUID
    let entry: AgentEntry
    /// AI が来るまでだけ持つ。来たあとは、鍵をこのiPhoneに残さない。
    var link: AgentLink?
    let followUp: Bool
    /// もう出した吹き出しの数。戻ったときに、声を最初からやり直さない。
    var shown = 0
    /// 端末に残し終えた項目。設定で消した基礎情報を、読み直しで戻さない。
    var kept: [UUID] = []

    static func createTable(_ db: Database) throws {
        try db.create(table: databaseTableName) { table in
            table.primaryKey("introduction", .blob)
            table.column("connection", .blob).notNull()
            table.column("entry", .text).notNull()
            table.column("link", .text)
            table.column("followUp", .boolean).notNull()
            table.column("shown", .integer).notNull()
            table.column("kept", .text).notNull()
        }
    }
}

extension LocalDatabase {
    func introductionProgress() throws -> IntroductionProgress? {
        try queue.read { db in try IntroductionProgress.fetchOne(db) }
    }

    /// 進行中の対話は 1 つだけ。
    func save(_ progress: IntroductionProgress?) throws {
        try queue.write { db in
            try IntroductionProgress.deleteAll(db)
            try progress?.insert(db)
        }
    }
}
