import Foundation

struct ImportCandidate: Identifiable, Equatable {
    let id = UUID()
    var title: String
    var dueAt: Date?
    var externalId: String?
    var goal = ""
    var labels: [String] = []
    var sourceTitle: String?
    var sourceType: NotionSourceKind?
    var on = true

    static func == (lhs: ImportCandidate, rhs: ImportCandidate) -> Bool {
        lhs.title == rhs.title
            && lhs.dueAt == rhs.dueAt
            && lhs.externalId == rhs.externalId
            && lhs.goal == rhs.goal
            && lhs.labels == rhs.labels
            && lhs.sourceTitle == rhs.sourceTitle
            && lhs.sourceType == rhs.sourceType
            && lhs.on == rhs.on
    }
}

struct NotionStatus: Decodable, Equatable {
    var configured: Bool
    var connected: Bool
    var workspaceName: String?
}

enum NotionSourceKind: String, Decodable, Equatable {
    case database
    case page
}

struct NotionDatabase: Decodable, Identifiable, Equatable {
    let id: String
    let title: String
}

struct NotionSource: Decodable, Identifiable, Equatable {
    let id: String
    let title: String
    let kind: NotionSourceKind

    var displayTitle: String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "無題" : trimmed
    }
}

struct NotionRow: Decodable, Equatable {
    var externalId: String
    var title: String
    var dueAt: Date?
    var goal: String
    var labels: [String]
    var sourceType: NotionSourceKind?
    var sourceId: String?
    var sourceTitle: String?
}

struct NotionCandidateLoad: Equatable {
    var candidates: [ImportCandidate]
    var truncated: Bool
}

struct ImportSelectionResult: Equatable {
    var imported: Int
    var skipped: Int
    var remaining: [ImportCandidate]
    var failedCount: Int
    var failureNote: String?
}

enum ImportNotice: Equatable {
    case notionNotConfigured
    case notionNoSharedSources
    case notionNeedsReconnect
    case notionRateLimited
    case noCandidates
    case loadFailed(detail: String)
    case disconnectFailed(detail: String)
    case importDone(imported: Int, skipped: Int)
    case importPartial(imported: Int, failed: Int, detail: String)
    case importFailed(detail: String)

    var requiresReconnect: Bool {
        self == .notionNeedsReconnect
    }
}

private struct NotionSourceList: Decodable { var sources: [NotionSource] }
private struct NotionRowList: Decodable {
    var rows: [NotionRow]
    var truncated: Bool?
}
private struct NotionCandidateResponse: Decodable {
    var sources: [NotionSource]
    var rows: [NotionRow]
    var truncated: Bool?
}
private struct NotionAuthorization: Decodable { var url: String }

/// Google タスクは端末から読み、Notion は FELSMATA のサーバーが本人の許可で読む。どちらも未完了の候補だけを出す。
enum TaskImport {
    static func googleTasks(accessToken: String) async throws -> [ImportCandidate] {
        let lists = try await json("https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=20", bearer: accessToken)
        var candidates: [ImportCandidate] = []
        for list in (lists["items"] as? [[String: Any]] ?? []).compactMap({ $0["id"] as? String }) {
            let encoded = list.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? list
            let page = try await json("https://tasks.googleapis.com/tasks/v1/lists/\(encoded)/tasks?showCompleted=false&maxResults=100", bearer: accessToken)
            candidates += parseGoogleTasks(page)
        }
        return candidates
    }

    static func parseGoogleTasks(_ page: [String: Any]) -> [ImportCandidate] {
        (page["items"] as? [[String: Any]] ?? []).compactMap { item -> ImportCandidate? in
            guard item["status"] as? String != "completed",
                  let title = (item["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else { return nil }
            return ImportCandidate(title: String(title.prefix(120)), dueAt: (item["due"] as? String).flatMap(Timestamp.parse),
                                   externalId: (item["id"] as? String).map { "google:\($0)" })
        }
    }

    static func candidates(_ rows: [NotionRow]) -> [ImportCandidate] {
        rows.map {
            ImportCandidate(title: $0.title, dueAt: $0.dueAt, externalId: $0.externalId,
                            goal: $0.goal, labels: $0.labels, sourceTitle: $0.sourceTitle, sourceType: $0.sourceType)
        }
    }

    /// 既に取り込んだ元 ID だけを除外する。題名だけでは隠さない（同名の別月・別件を残す）。
    static func filterNew(_ fetched: [ImportCandidate], existingExternalIds: Set<String>) -> [ImportCandidate] {
        fetched.filter { candidate in
            guard let id = candidate.externalId, !id.isEmpty else { return true }
            return !existingExternalIds.contains(id)
        }
    }

    static func input(for candidate: ImportCandidate, categories: [TaskCategory]) -> NewTaskInput {
        let category = candidate.labels.lazy.compactMap { label in categories.first { $0.name == label } }.first
        return NewTaskInput(title: candidate.title, categoryId: category?.serverID, dueAt: candidate.dueAt,
                            status: "inbox", source: "import", goal: String(candidate.goal.prefix(200)), externalId: candidate.externalId)
    }

    static func notice(for error: Error) -> ImportNotice {
        switch error {
        case APIClient.Failure.server(let status, let code) where status == 503 && code == "notion_not_configured":
            return .notionNotConfigured
        case APIClient.Failure.server(let status, let code)
            where status == 409 || (status == 404 && code == "notion_not_connected"):
            return .notionNeedsReconnect
        case APIClient.Failure.server(let status, _) where status == 429:
            return .notionRateLimited
        default:
            return .loadFailed(detail: APIClient.Failure.note(for: error))
        }
    }

    static func importCandidates(
        _ candidates: [ImportCandidate],
        categories: [TaskCategory],
        send: (NewTaskInput) async throws -> Void
    ) async -> ImportSelectionResult {
        var imported = 0
        var skipped = 0
        var failedCount = 0
        var failureNote: String?
        var remaining: [ImportCandidate] = []

        for candidate in candidates where candidate.on {
            do {
                try await send(input(for: candidate, categories: categories))
                imported += 1
            } catch APIClient.Failure.server(let status, _) where status == 409 {
                skipped += 1
            } catch {
                failedCount += 1
                failureNote = failureNote ?? APIClient.Failure.note(for: error)
                remaining.append(candidate)
            }
        }

        return ImportSelectionResult(imported: imported, skipped: skipped, remaining: remaining,
                                     failedCount: failedCount, failureNote: failureNote)
    }

    static func notice(for result: ImportSelectionResult) -> ImportNotice {
        if result.failedCount == 0 {
            return .importDone(imported: result.imported, skipped: result.skipped)
        }
        let detail = result.failureNote ?? "不明なエラー"
        if result.imported > 0 {
            return .importPartial(imported: result.imported, failed: result.failedCount, detail: detail)
        }
        return .importFailed(detail: detail)
    }

    /// サーバーの戻り先が渡す code と state。拒否されたときは取り消しとして扱う。
    static func notionReply(_ callback: URL) throws -> (code: String, state: String) {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first { $0.name == name }?.value }
        if value("error") != nil { throw AuthFailure.cancelled }
        guard callback.scheme == "felsmata", callback.host == "notion", let code = value("code"), let state = value("state") else {
            throw AuthFailure.failed
        }
        return (code, state)
    }

    @MainActor
    static func connectNotion(api: APIClient, web: WebAuthorization) async throws {
        let start: NotionAuthorization = try await api.send("POST", "/v1/notion/authorize", [String: String]())
        guard let url = URL(string: start.url) else { throw AuthFailure.failed }
        let reply = try notionReply(try await web.callback(for: url, scheme: "felsmata", ephemeral: false))
        try await api.send("POST", "/v1/notion/connect", ["code": reply.code, "state": reply.state])
    }

    static func notionStatus(api: APIClient) async throws -> NotionStatus {
        try await api.get("/v1/notion")
    }

    static func notionSources(api: APIClient) async throws -> [NotionSource] {
        let list: NotionSourceList = try await api.get("/v1/notion/sources")
        return list.sources
    }

    static func notionCandidates(api: APIClient, source: NotionSource) async throws -> NotionCandidateLoad {
        let segment = source.kind == .database ? "databases" : "pages"
        let list: NotionRowList = try await api.get("/v1/notion/\(segment)/\(source.id)/rows")
        return NotionCandidateLoad(candidates: candidates(list.rows), truncated: list.truncated ?? false)
    }

    static func notionAllCandidates(api: APIClient) async throws -> (sources: [NotionSource], load: NotionCandidateLoad) {
        let response: NotionCandidateResponse = try await api.get("/v1/notion/candidates")
        return (response.sources, NotionCandidateLoad(candidates: candidates(response.rows), truncated: response.truncated ?? false))
    }

    private static func json(_ address: String, bearer: String) async throws -> [String: Any] {
        guard let url = URL(string: address) else { throw APIClient.Failure.notConfigured }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIClient.Failure.server(status: (response as? HTTPURLResponse)?.statusCode ?? 0, code: "import_failed")
        }
        return object
    }
}
