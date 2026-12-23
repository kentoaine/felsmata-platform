import Foundation
import Testing
@testable import FELSMATA

struct NotionImportTests {
    @Test func decodesRowsWithAndWithoutOriginMetadata() throws {
        let withOrigin = try APIClient.decoder.decode([NotionRow].self, from: Data("""
        [
          {"externalId":"notion:block:b-1","title":"資料を送る","dueAt":null,"goal":"","labels":[],"sourceType":"page","sourceId":"p-1","sourceTitle":"ゼミ議事録"},
          {"externalId":"notion:p-2","title":"課題","dueAt":null,"goal":"メモ","labels":["授業"]}
        ]
        """.utf8))
        let candidates = TaskImport.candidates(withOrigin)
        #expect(candidates.count == 2)
        #expect(candidates[0].sourceType == .page)
        #expect(candidates[0].sourceTitle == "ゼミ議事録")
        #expect(candidates[1].sourceType == nil)
        #expect(candidates[1].sourceTitle == nil)
        #expect(candidates[1].goal == "メモ")
        #expect(candidates[1].labels == ["授業"])
    }

    @Test func distinguishesNotionErrorNotices() {
        #expect(TaskImport.notice(for: APIClient.Failure.server(status: 503, code: "notion_not_configured")) == .notionNotConfigured)
        #expect(TaskImport.notice(for: APIClient.Failure.server(status: 409, code: "notion_reauthorization_required")) == .notionNeedsReconnect)
        #expect(TaskImport.notice(for: APIClient.Failure.server(status: 404, code: "notion_not_connected")) == .notionNeedsReconnect)
        #expect(TaskImport.notice(for: APIClient.Failure.server(status: 429, code: "notion_rate_limited")) == .notionRateLimited)
        #expect(TaskImport.notice(for: APIClient.Failure.offline) == .loadFailed(detail: "通信できない"))
        #expect(TaskImport.notice(for: APIClient.Failure.server(status: 404, code: "notion_not_found")) == .loadFailed(detail: "サーバー 404 notion_not_found"))
    }

    @Test func importCandidatesKeepsFailedItemsAndSkipsDuplicates() async {
        let items = [
            ImportCandidate(title: "成功する候補", externalId: "notion:p-1", on: true),
            ImportCandidate(title: "登録済みの候補", externalId: "notion:p-2", on: true),
            ImportCandidate(title: "失敗する候補", externalId: "notion:p-3", on: true),
            ImportCandidate(title: "外した候補", externalId: "notion:p-4", on: false),
        ]
        let result = await TaskImport.importCandidates(items, categories: []) { input in
            switch input.externalId {
            case "notion:p-1": return
            case "notion:p-2": throw APIClient.Failure.server(status: 409, code: "duplicate")
            case "notion:p-3": throw APIClient.Failure.offline
            default: Issue.record("選択していない候補を送った")
            }
        }
        #expect(result.imported == 1)
        #expect(result.skipped == 1)
        #expect(result.failedCount == 1)
        #expect(result.remaining.map(\.title) == ["失敗する候補"])
        #expect(TaskImport.notice(for: result) == .importPartial(imported: 1, failed: 1, detail: "通信できない"))
    }

    @Test func importCandidatesReportsCleanSuccessAndAllFailure() async {
        let one = [ImportCandidate(title: "資料を読む", externalId: "notion:block:b-1", on: true)]
        let ok = await TaskImport.importCandidates(one, categories: []) { _ in }
        #expect(ok.remaining.isEmpty)
        #expect(TaskImport.notice(for: ok) == .importDone(imported: 1, skipped: 0))

        let fail = await TaskImport.importCandidates(one, categories: []) { _ in
            throw APIClient.Failure.server(status: 502, code: "database_error")
        }
        #expect(fail.remaining.count == 1)
        #expect(TaskImport.notice(for: fail) == .importFailed(detail: "サーバー 502 database_error"))
    }

    @Test func notionSourceDisplayTitleFallsBackForBlank() {
        #expect(NotionSource(id: "1", title: "  ", kind: .page).displayTitle == "無題")
        #expect(NotionSource(id: "2", title: "ゼミ議事録", kind: .page).displayTitle == "ゼミ議事録")
    }
}
