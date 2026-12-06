import SwiftUI

struct ImportCandidate: Identifiable, Equatable {
    let id = UUID()
    var title: String
    var dueAt: Date?
    var on = true

    static func == (lhs: ImportCandidate, rhs: ImportCandidate) -> Bool {
        lhs.title == rhs.title && lhs.dueAt == rhs.dueAt && lhs.on == rhs.on
    }
}

struct NotionDatabase: Identifiable, Equatable {
    let id: String
    let title: String
}

/// Google タスクと Notion から、まだ終わっていないタスクの名前と締切だけを読む。読んだ内容はこの端末から直接 FELSMATA に登録する。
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
            return ImportCandidate(title: String(title.prefix(120)), dueAt: (item["due"] as? String).flatMap(Timestamp.parse))
        }
    }

    static func notionDatabases(token: String) async throws -> [NotionDatabase] {
        let result = try await json("https://api.notion.com/v1/search", bearer: token, notion: true,
                                    body: ["filter": ["property": "object", "value": "database"], "page_size": 50])
        return (result["results"] as? [[String: Any]] ?? []).compactMap { database -> NotionDatabase? in
            guard let id = database["id"] as? String else { return nil }
            let title = plainText(database["title"])
            return NotionDatabase(id: id, title: title.isEmpty ? "名前なし" : title)
        }
    }

    static func notionTasks(token: String, database: String) async throws -> [ImportCandidate] {
        parseNotionPages(try await json("https://api.notion.com/v1/databases/\(database)/query", bearer: token, notion: true, body: ["page_size": 100]))
    }

    /// 完了のチェックが付いた行と、ステータスが完了のグループにある行は除く。
    static func parseNotionPages(_ result: [String: Any]) -> [ImportCandidate] {
        let doneNames: Set<String> = ["done", "complete", "completed", "完了", "済", "済み"]
        return (result["results"] as? [[String: Any]] ?? []).compactMap { page -> ImportCandidate? in
            guard let properties = page["properties"] as? [String: [String: Any]] else { return nil }
            var title = ""
            var due: Date?
            for property in properties.values {
                switch property["type"] as? String {
                case "title": title = plainText(property["title"])
                case "checkbox": if property["checkbox"] as? Bool == true { return nil }
                case "status":
                    let name = ((property["status"] as? [String: Any])?["name"] as? String ?? "").lowercased()
                    if doneNames.contains(name) { return nil }
                case "date":
                    if due == nil, let start = (property["date"] as? [String: Any])?["start"] as? String {
                        due = Timestamp.parse(start) ?? Timestamp.date(day: String(start.prefix(10))).map { $0.addingTimeInterval(86_340) }
                    }
                default: break
                }
            }
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : ImportCandidate(title: String(trimmed.prefix(120)), dueAt: due)
        }
    }

    private static func plainText(_ value: Any?) -> String {
        (value as? [[String: Any]] ?? []).compactMap { $0["plain_text"] as? String }.joined()
    }

    private static func json(_ address: String, bearer: String, notion: Bool = false, body: [String: Any]? = nil) async throws -> [String: Any] {
        guard let url = URL(string: address) else { throw APIClient.Failure.notConfigured }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        if notion { request.setValue("2022-06-28", forHTTPHeaderField: "Notion-Version") }
        if let body {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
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
    @State private var notionToken = ""
    @State private var databases: [NotionDatabase] = []
    @State private var busy = false
    @State private var failed = false
    @State private var imported: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                source("Google タスク", symbol: "checklist") {
                    await load { try await TaskImport.googleTasks(accessToken: try await auth.googleTasksToken()) }
                }
                source("Notion", symbol: "doc.text") {
                    databases = (try? await TaskImport.notionDatabases(token: notionToken)) ?? []
                    failed = databases.isEmpty
                }
                .disabled(notionToken.isEmpty)
                .opacity(notionToken.isEmpty ? 0.45 : 1)
            }
            SecureField("Notion のインテグレーションのシークレット", text: $notionToken)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.system(size: 14))
                .padding(.horizontal, 14)
                .frame(height: 46)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 12))

            if !databases.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(databases) { database in
                            Button(database.title) {
                                Task { await load { try await TaskImport.notionTasks(token: notionToken, database: database.id) } }
                            }
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 13)
                            .frame(height: 36)
                            .overlay(Capsule().stroke(Theme.line))
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }

            if busy { ProgressView().tint(Theme.action).frame(maxWidth: .infinity) }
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
                                if let due = candidate.dueAt {
                                    Text(TaskMapping.dueText(due, now: .now))
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(Theme.text3)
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
            let input = NewTaskInput(title: candidate.title, dueAt: candidate.dueAt, source: "import")
            let created: TaskDTO? = try? await store.api.send("POST", "/v1/tasks", input)
            if created != nil { count += 1 }
        }
        candidates = []
        imported = count
        await store.load()
    }
}
