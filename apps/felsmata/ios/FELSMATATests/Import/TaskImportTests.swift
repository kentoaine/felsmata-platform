import Foundation
import Testing
@testable import FELSMATA

struct TaskImportTests {
    @Test func googleTasksSkipCompletedAndBlank() {
        let page: [String: Any] = ["items": [
            ["title": " レポートを出す ", "status": "needsAction", "due": "2026-12-10T00:00:00.000Z"],
            ["title": "終わったもの", "status": "completed"],
            ["title": "   ", "status": "needsAction"],
        ]]
        let found = TaskImport.parseGoogleTasks(page)
        #expect(found.map(\.title) == ["レポートを出す"])
        #expect(found.first?.dueAt == Timestamp.parse("2026-12-10T00:00:00Z"))
    }

    @Test func googleTasksKeepTheirSourceID() {
        let found = TaskImport.parseGoogleTasks(["items": [["id": "g-1", "title": "読む", "status": "needsAction"]]])
        #expect(found.first?.externalId == "google:g-1")
    }

    @Test func notionRowsBecomeTasksWithGoalAndCategory() throws {
        let rows = try APIClient.decoder.decode([NotionRow].self, from: Data("""
        [{"externalId":"notion:p-1","title":"統計の課題","dueAt":"2026-12-15T14:59:00.000Z","goal":"第3章の演習","labels":["授業","統計学"]}]
        """.utf8))
        let candidate = try #require(TaskImport.candidates(rows).first)
        let statistics = TaskCategory(serverID: UUID(), name: "統計学", color: .clear)
        let input = TaskImport.input(for: candidate, categories: [TaskCategory(serverID: UUID(), name: "研究", color: .clear), statistics])
        #expect(input.categoryId == statistics.serverID)
        #expect(input.goal == "第3章の演習")
        #expect(input.externalId == "notion:p-1")
        #expect(input.source == "import")
        #expect(input.dueAt == Timestamp.parse("2026-12-15T14:59:00Z"))
    }

    @Test func filterNewKeepsSameTitleWhenExternalIdsDiffer() {
        let january = ImportCandidate(title: "月次報告書を提出する", externalId: "notion:jan")
        let february = ImportCandidate(title: "月次報告書を提出する", externalId: "notion:feb")
        let again = ImportCandidate(title: "月次報告書を提出する", externalId: "notion:jan")
        let noId = ImportCandidate(title: "月次報告書を提出する")
        let kept = TaskImport.filterNew([january, february, again, noId], existingExternalIds: ["notion:jan"])
        #expect(kept.map(\.externalId) == ["notion:feb", nil])
        #expect(kept.map(\.title) == ["月次報告書を提出する", "月次報告書を提出する"])
    }

    @Test func filterNewDoesNotHideByTitleAlone() {
        let candidate = ImportCandidate(title: "資料を読む", externalId: "notion:new")
        let kept = TaskImport.filterNew([candidate], existingExternalIds: [])
        #expect(kept == [candidate])
    }

    @Test func renamedImportIsRecognizedByItsSourceID() throws {
        let row = try APIClient.decoder.decode(TaskDTO.self, from: Data("""
        {"id":"\(UUID().uuidString)","title":"変更後","goal":"","status":"inbox","source":"import",
         "load":"normal","created_at":"2026-12-15T14:59:00Z","external_id":"google:jan"}
        """.utf8))
        let previous = ImportCandidate(title: "変更前", externalId: "google:jan")
        let other = ImportCandidate(title: "変更後", externalId: "google:feb")
        let kept = TaskImport.filterNew([previous, other], existingExternalIds: Set([row].compactMap(\.externalId)))
        #expect(kept == [other])
    }

    @Test func notionReplyNeedsCodeAndState() throws {
        func url(_ text: String) throws -> URL { try #require(URL(string: text)) }
        let reply = try TaskImport.notionReply(try url("felsmata://notion?code=c-1&state=s-1"))
        #expect(reply.code == "c-1" && reply.state == "s-1")
        let denied = try url("felsmata://notion?error=denied")
        let noState = try url("felsmata://notion?code=c-1")
        let otherHost = try url("felsmata://other?code=c-1&state=s-1")
        #expect(throws: AuthFailure.cancelled) { try TaskImport.notionReply(denied) }
        #expect(throws: AuthFailure.failed) { try TaskImport.notionReply(noState) }
        #expect(throws: AuthFailure.failed) { try TaskImport.notionReply(otherHost) }
    }
}
