import SwiftUI

struct ImportCandidate: Identifiable, Equatable {
    let id = UUID()
    var title: String
    var dueAt: Date?
    var externalId: String?
    var goal = ""
    var labels: [String] = []
    var on = true

    static func == (lhs: ImportCandidate, rhs: ImportCandidate) -> Bool {
        lhs.title == rhs.title && lhs.dueAt == rhs.dueAt && lhs.externalId == rhs.externalId && lhs.on == rhs.on
    }
}

struct NotionStatus: Decodable, Equatable {
    var configured: Bool
    var connected: Bool
}

struct NotionDatabase: Decodable, Identifiable, Equatable {
    let id: String
    let title: String
}

struct NotionRow: Decodable, Equatable {
    var externalId: String
    var title: String
    var dueAt: Date?
    var goal: String
    var labels: [String]
}

private struct NotionDatabaseList: Decodable { var databases: [NotionDatabase] }
private struct NotionRowList: Decodable { var rows: [NotionRow] }
private struct NotionAuthorization: Decodable { var url: String }

/// Google タスクは端末から読み、Notion は FELSMATA のサーバーが本人の許可で読む。どちらも未完了の行だけを候補にする。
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
        rows.map { ImportCandidate(title: $0.title, dueAt: $0.dueAt, externalId: $0.externalId, goal: $0.goal, labels: $0.labels) }
    }

    static func input(for candidate: ImportCandidate, categories: [TaskCategory]) -> NewTaskInput {
        let category = candidate.labels.lazy.compactMap { label in categories.first { $0.name == label } }.first
        return NewTaskInput(title: candidate.title, categoryId: category?.serverID, dueAt: candidate.dueAt, source: "import",
                            goal: String(candidate.goal.prefix(200)), externalId: candidate.externalId)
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

    static func notionDatabases(api: APIClient) async throws -> [NotionDatabase] {
        let list: NotionDatabaseList = try await api.get("/v1/notion/databases")
        return list.databases
    }

    static func notionCandidates(api: APIClient, database: String) async throws -> [ImportCandidate] {
        let list: NotionRowList = try await api.get("/v1/notion/databases/\(database)/rows")
        return candidates(list.rows)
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

struct TaskImportView: View {
    @Environment(Store.self) private var store
    @Environment(Auth.self) private var auth
    @State private var candidates: [ImportCandidate] = []
    @State private var notion: NotionStatus?
    @State private var web = WebAuthorization()
    @State private var databases: [NotionDatabase] = []
    @State private var chosenDatabase: String?
    @State private var busy = false
    @State private var failed = false
    @State private var imported: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                source("Google タスク", symbol: "checklist") {
                    await load { try await TaskImport.googleTasks(accessToken: try await auth.googleTasksToken()) }
                }
                source("Notion", symbol: "doc.text") { await openNotion() }
                    .disabled(notion?.configured != true || busy)
                    .opacity(notion?.configured == true ? 1 : 0.45)
            }

            if !databases.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(databases) { database in
                            Button(database.title.isEmpty ? "—" : database.title) {
                                chosenDatabase = database.id
                                Task { await load { try await TaskImport.notionCandidates(api: store.api, database: database.id) } }
                            }
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 13)
                            .frame(height: 36)
                            .overlay(Capsule().stroke(chosenDatabase == database.id ? Theme.action : Theme.line))
                        }
                        Button {
                            Task { await disconnectNotion() }
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 13, weight: .bold))
                                .foregroundStyle(Theme.text3)
                                .frame(width: 36, height: 36)
                        }
                        .accessibilityLabel("Notion の接続を解除")
                    }
                }
                .scrollIndicators(.hidden)
            }

            if busy { SkeletonRows(count: 3) }
            if failed {
                Label("読み込めませんでした", systemImage: "exclamationmark.triangle")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text3)
            }
            if let imported {
                Label("\(imported)", systemImage: "checkmark")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Theme.action)
                    .accessibilityLabel("\(imported)件を取り込みました")
            }

            if !candidates.isEmpty {
                VStack(spacing: 0) {
                    ForEach($candidates) { $candidate in
                        Toggle(isOn: $candidate.on) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(candidate.title).font(.system(size: 15, weight: .semibold)).lineLimit(2)
                                let detail = (candidate.dueAt.map { [TaskMapping.dueText($0, now: .now)] } ?? []) + candidate.labels.prefix(2)
                                if !detail.isEmpty {
                                    Text(detail.joined(separator: " · "))
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(Theme.text3)
                                        .lineLimit(1)
                                }
                            }
                        }
                        .tint(Theme.fill)
                        .frame(minHeight: 52)
                    }
                }
                .padding(.leading, 16)
                .padding(.trailing, 10)
                .card()

                let count = candidates.filter(\.on).count
                Button {
                    Task { await importSelected() }
                } label: {
                    Label("\(count)", systemImage: "tray.and.arrow.down")
                        .font(.system(size: 16, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                }
                .disabled(count == 0 || busy)
                .accessibilityLabel("\(count)件を取り込む")
            }
        }
        .task { notion = try? await store.api.get("/v1/notion") }
    }

    private func source(_ name: String, symbol: String, action: @escaping () async -> Void) -> some View {
        Button {
            Task { await action() }
        } label: {
            Label(name, systemImage: symbol)
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius).stroke(Theme.line))
        }
    }

    private func openNotion() async {
        guard let status = notion, status.configured else { return }
        if !status.connected {
            do {
                try await TaskImport.connectNotion(api: store.api, web: web)
                notion?.connected = true
            } catch AuthFailure.cancelled {
                return
            } catch {
                failed = true
                return
            }
        }
        busy = true
        defer { busy = false }
        do {
            databases = try await TaskImport.notionDatabases(api: store.api)
            failed = databases.isEmpty
        } catch let APIClient.Failure.server(status, _) where status == 404 || status == 409 {
            notion?.connected = false
            failed = true
        } catch {
            failed = true
        }
    }

    private func disconnectNotion() async {
        guard (try? await store.api.delete("/v1/notion")) != nil else {
            failed = true
            return
        }
        notion?.connected = false
        databases = []
        chosenDatabase = nil
        candidates = []
    }

    private func load(_ fetch: () async throws -> [ImportCandidate]) async {
        busy = true
        defer { busy = false }
        do {
            let existing = Set(store.tasks.map(\.title) + store.inbox.map(\.title))
            candidates = try await fetch().filter { !existing.contains($0.title) }
            failed = false
            imported = nil
        } catch {
            failed = true
        }
    }

    private func importSelected() async {
        busy = true
        defer { busy = false }
        var count = 0
        for candidate in candidates where candidate.on {
            let created: TaskDTO? = try? await store.api.send("POST", "/v1/tasks", TaskImport.input(for: candidate, categories: store.categories))
            if created != nil { count += 1 }
        }
        candidates = []
        imported = count
        await store.load()
    }
}
