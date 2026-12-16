#if DEBUG
import Foundation

/// サーバーなしで画面と Store を動かすための、メモリ上の代役。起動引数 `-sampleData` とテストで使う。
actor SampleServer {
    private var profile: ProfileDTO
    private var categories: [CategoryDTO]
    private var tasks: [TaskDTO]
    private var connections: [McpConnection]
    private var unfinishedSteps: [UUID: Set<UUID>] = [:]
    private(set) var requests: [String] = []
    let now: Date
    private var offline: Bool

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(Timestamp.format(date))
        }
        return encoder
    }()

    init(now: Date = .now, onboarded: Bool = true, offline: Bool = false) {
        self.now = now
        self.offline = offline
        connections = [
            McpConnection(id: UUID(), clientName: "資料を探す AI", redirectHost: "research.example",
                          createdAt: now.addingTimeInterval(-300), lastUsedAt: now, lastScheduleReadAt: nil),
            McpConnection(id: UUID(), clientName: "仕事の AI", redirectHost: "work.example",
                          createdAt: now.addingTimeInterval(-172_800), lastUsedAt: now, lastScheduleReadAt: now.addingTimeInterval(-600)),
            McpConnection(id: UUID(), clientName: "読書の AI", redirectHost: "reading.example",
                          createdAt: now.addingTimeInterval(-259_200), lastUsedAt: now, lastScheduleReadAt: now.addingTimeInterval(-172_800)),
        ]
        let user = UUID()
        profile = ProfileDTO(userId: user, displayName: "", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 450,
                             morningCallMinutes: 480, eveningCallMinutes: 1320, metricSources: MetricSources(),
                             onboardedAt: onboarded ? Timestamp.format(now) : nil)
        let names = ["FELSMATA", "Lab", "Home work", "読書"]
        let groups = names.enumerated().map { CategoryDTO(id: UUID(), name: $1, color: TaskMapping.palette[$0], position: $0) }
        categories = groups
        let day = Calendar.current.startOfDay(for: now)
        func task(_ title: String, dueInDays: Int, category: Int, status: String = "open", source: String = "manual",
                  steps: [(String, Bool)]) -> TaskDTO {
            let id = UUID()
            return TaskDTO(id: id, categoryId: groups[category].id, title: title, goal: "", dueAt: day.addingTimeInterval(TimeInterval(dueInDays * 86_400 + 86_340)),
                           load: "normal", status: status, source: source, createdAt: now, completedAt: nil,
                           fmTaskSteps: steps.enumerated().map { index, step in
                               StepDTO(id: UUID(), taskId: id, title: step.0, minutes: 25, position: index, doneAt: step.1 ? Timestamp.format(now) : nil)
                           })
        }
        tasks = [
            task("発表資料の作成", dueInDays: 1, category: 0,
                 steps: [("発表目的の整理", true), ("スライドの見出しを3つ", false), ("各スライドの執筆", false), ("全体の確認", false)]),
            task("実験レポート", dueInDays: 2, category: 1, steps: [("データの整理", false), ("考察", false), ("体裁", false)]),
            task("メールの返信", dueInDays: 0, category: 2, steps: [("返信", false)]),
            task("研究室の資料を確認する", dueInDays: 0, category: 1, status: "inbox", source: "call", steps: [("研究室の資料を確認する", false)]),
            task("ミーティングの日程を返信する", dueInDays: 0, category: 2, status: "inbox", source: "watch", steps: [("ミーティングの日程を返信する", false)]),
        ]
        tasks[0].plannedAt = now
    }

    func disconnect() { offline = true }

    func respond(to request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let method = request.httpMethod ?? "GET"
        let path = request.url?.path ?? ""
        requests.append("\(method) \(path)")
        if offline { throw APIClient.Failure.offline }
        let body = request.httpBody ?? Data()
        let parts = path.split(separator: "/").map(String.init)

        func reply<Value: Encodable>(_ value: Value, status: Int = 200) throws -> (Data, HTTPURLResponse) {
            guard let response = HTTPURLResponse(url: request.url ?? URL(fileURLWithPath: "/"), statusCode: status, httpVersion: nil, headerFields: nil) else {
                throw APIClient.Failure.offline
            }
            return (try Self.encoder.encode(value), response)
        }
        func index(of id: String) -> Int? { tasks.firstIndex { $0.id.uuidString.lowercased() == id.lowercased() } }

        switch (method, parts.dropFirst().first, parts.count) {
        case ("GET", "mcp", 3) where parts[2] == "connections":
            return try reply(McpConnectionsResponse(serverUrl: "https://sample.invalid/mcp", connections: connections))
        case ("POST", "mcp", 3) where parts[2] == "pairing":
            let alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
            func group() -> String { String(alphabet.shuffled().prefix(5)) }
            return try reply(McpPairing(code: "\(group())-\(group())", expiresAt: Date.now.addingTimeInterval(600)), status: 201)
        case ("DELETE", "mcp", 4) where parts[2] == "connections":
            connections.removeAll { $0.id == UUID(uuidString: parts[3]) }
            return try reply([String: String](), status: 204)
        case ("GET", "me", 2):
            return try reply(MeResponse(profile: profile, categories: categories))
        case ("PUT", "me", 2):
            struct Patch: Decodable {
                var displayName: String?; var bedtimeMinutes: Int?; var wakeMinutes: Int?; var onboarded: Bool?
                var morningCallMinutes: Int?; var eveningCallMinutes: Int?
                var morningCallAuto: Bool?
                var eveningCallAuto: Bool?
                var aiConsent: AIConsent?
            }
            let patch = try JSONDecoder().decode(Patch.self, from: body)
            let keys = try JSONSerialization.jsonObject(with: body) as? [String: Any]
            if keys?["morningCallMinutes"] != nil { profile.morningCallMinutes = patch.morningCallMinutes }
            if let automatic = patch.morningCallAuto { profile.morningCallAuto = automatic }
            if keys?["eveningCallMinutes"] != nil { profile.eveningCallMinutes = patch.eveningCallMinutes }
            if let automatic = patch.eveningCallAuto { profile.eveningCallAuto = automatic }
            profile.displayName = patch.displayName ?? profile.displayName
            profile.bedtimeMinutes = patch.bedtimeMinutes ?? profile.bedtimeMinutes
            profile.wakeMinutes = patch.wakeMinutes ?? profile.wakeMinutes
            if patch.onboarded == true { profile.onboardedAt = Timestamp.format(now) }
            if let consent = patch.aiConsent {
                profile.aiConsentVersion = consent.version
                profile.aiConsentAt = consent.enabled ? Timestamp.format(now) : nil
            }
            return try reply(MeResponse(profile: profile, categories: categories))
        case ("GET", "tasks", 2):
            return try reply(TasksResponse(categories: categories, tasks: tasks))
        case ("POST", "tasks", 2):
            struct New: Decodable { var title: String; var categoryId: UUID?; var minutes: Int?; var dueAt: Date?; var plannedAt: Date? }
            let new = try APIClient.decoder.decode(New.self, from: body)
            let id = UUID()
            let created = TaskDTO(id: id, categoryId: new.categoryId, title: new.title, goal: "", dueAt: new.dueAt,
                                  plannedAt: new.plannedAt, load: "normal", status: "open",
                                  source: "manual", createdAt: now, completedAt: nil,
                                  fmTaskSteps: [StepDTO(id: UUID(), taskId: id, title: new.title, minutes: new.minutes ?? 25, position: 0, doneAt: nil)])
            tasks.append(created)
            return try reply(created, status: 201)
        case ("PATCH", "tasks", 3):
            struct Patch: Decodable { var categoryId: UUID?; var status: String? }
            guard let found = index(of: parts[2]) else { return try reply(["error": "task_not_found"], status: 404) }
            let patch = try JSONDecoder().decode(Patch.self, from: body)
            tasks[found].categoryId = patch.categoryId ?? tasks[found].categoryId
            if let status = patch.status, status != tasks[found].status {
                let task = tasks[found]
                if status == "done" {
                    unfinishedSteps[task.id] = Set(task.fmTaskSteps.filter { $0.doneAt == nil }.map(\.id))
                }
                for (i, step) in task.fmTaskSteps.enumerated() where unfinishedSteps[task.id]?.contains(step.id) == true {
                    tasks[found].fmTaskSteps[i].doneAt = status == "done" ? Timestamp.format(now) : nil
                }
                if status != "done" { unfinishedSteps[task.id] = nil }
                tasks[found].status = status
                tasks[found].completedAt = status == "done" ? now : nil
            }
            return try reply(tasks[found])
        case ("DELETE", "tasks", 3):
            tasks.removeAll { $0.id.uuidString.lowercased() == parts[2].lowercased() }
            return try reply([String: String](), status: 204)
        case ("PATCH", "steps", 3):
            struct Patch: Decodable { var done: Bool }
            let done = try JSONDecoder().decode(Patch.self, from: body).done
            for taskIndex in tasks.indices {
                guard let stepIndex = tasks[taskIndex].fmTaskSteps.firstIndex(where: { $0.id.uuidString.lowercased() == parts[2].lowercased() }) else { continue }
                tasks[taskIndex].fmTaskSteps[stepIndex].doneAt = done ? Timestamp.format(now) : nil
                let allDone = tasks[taskIndex].fmTaskSteps.allSatisfy { $0.doneAt != nil }
                if allDone != (tasks[taskIndex].status == "done") {
                    tasks[taskIndex].status = allDone ? "done" : "open"
                    tasks[taskIndex].completedAt = allDone ? now : nil
                }
                return try reply(tasks[taskIndex])
            }
            return try reply(["error": "step_not_found"], status: 404)
        case ("POST", "plan", 3):
            struct Input: Decodable { var events: [FutureBusyInterval] }
            let input = try APIClient.decoder.decode(Input.self, from: body)
            return try reply(plan(events: input.events.map { BusyInterval(start: $0.start, end: $0.end, title: "", noTaskOnly: $0.noTaskOnly) }))
        case ("PUT", "calls", 3):
            return try reply(["calls": [String]()])
        case ("POST", "calls", 4) where parts.last == "apply":
            struct Review: Decodable { let acceptedIds: [UUID] }
            let selection = try JSONDecoder().decode(Review.self, from: body)
            return try reply(["applied": selection.acceptedIds.count])
        case ("GET", "calls", 2):
            return try reply(CallsResponse(calls: [CallDTO(id: UUID(), kind: "morning", startedAt: now.addingTimeInterval(-7200),
                                                           endedAt: now.addingTimeInterval(-6960), summary: "")]))
        default:
            return try reply([String: String](), status: 204)
        }
    }

    private func plan(events: [BusyInterval]) -> DayPlanDTO {
        let hour = Calendar.current.dateInterval(of: .hour, for: now)?.start ?? now
        func at(_ minutes: Int) -> Date { hour.addingTimeInterval(TimeInterval(minutes * 60)) }
        func block(_ kind: String, _ start: Int, _ length: Int, task: Int? = nil) -> PlanBlock {
            let item = task.map { tasks[$0] }
            return PlanBlock(kind: kind, start: at(start).timeIntervalSince1970 * 1000, end: at(start + length).timeIntervalSince1970 * 1000,
                             taskId: item?.id, stepId: item?.fmTaskSteps.first { $0.doneAt == nil }?.id,
                             title: item?.fmTaskSteps.first { $0.doneAt == nil }?.title ?? "")
        }
        let bedtime = Calendar.current.startOfDay(for: now).addingTimeInterval(86_400)
        return DayPlanDTO(
            date: Timestamp.planDay(now), level: "steady",
            blocks: [block("focus", 0, 25, task: 0), block("break", 25, 5), block("focus", 150, 25, task: 1),
                     block("break", 175, 5), block("focus", 180, 25, task: 1), block("break", 205, 15)],
            events: events,
            windDownAt: bedtime.addingTimeInterval(-3600), bedtimeAt: bedtime, sleepDebtMinutes: 40)
    }
}

enum SampleData {
    private static func calendarEvents(now: Date) -> [BusyInterval] {
        let hour = Calendar.current.dateInterval(of: .hour, for: now)?.start ?? now
        func at(_ minutes: Int) -> Date { hour.addingTimeInterval(TimeInterval(minutes * 60)) }
        return [BusyInterval(start: at(-60), end: at(-5), title: "講義"),
                BusyInterval(start: at(30), end: at(90), title: "チームMTG"),
                BusyInterval(start: at(300), end: at(420), title: "実験")]
    }

    /// 60 日ぶんの、それらしく揺れる健康の値。
    static func metrics(now: Date = .now, days: Int = 60) -> [DailyMetrics] {
        var state: UInt64 = 42
        func noise() -> Double {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Double(state >> 33) / Double(1 << 31) - 0.5
        }
        let calendar = Calendar.current
        return (0..<days).reversed().compactMap { offset -> DailyMetrics? in
            guard let date = calendar.date(byAdding: .day, value: -offset, to: calendar.startOfDay(for: now)) else { return nil }
            let slept = 385 + noise() * 110
            let start = date.addingTimeInterval((0.8 + noise() * 0.9) * 3600)
            return DailyMetrics(day: Timestamp.day(date), sleepMinutes: slept, deepMinutes: 70 + noise() * 30, remMinutes: 95 + noise() * 30,
                                sleepStart: start, sleepEnd: start.addingTimeInterval((slept + 25) * 60),
                                hrv: 55 + noise() * 18, restingHeartRate: 58 + noise() * 7, respiratoryRate: 14.2 + noise() * 1.4)
        }
    }

    @MainActor
    static func store(onboarded: Bool = true, offline: Bool = false) -> Store? {
        store(server: SampleServer(onboarded: onboarded, offline: offline))
    }

    @MainActor
    static func store(server: SampleServer) -> Store? {
        guard let database = try? LocalDatabase(path: nil), let url = URL(string: "https://sample.invalid") else { return nil }
        let api = APIClient(baseURL: url, accessToken: { "sample" }, transport: {
            try await server.respond(to: $0)
        })
        let events = calendarEvents(now: server.now)
        return Store(api: api, database: database, sources: DeviceSources(
            healthMetrics: { days in metrics(days: max(days, 60)) },
            events: { start, end in events.filter { $0.end > start && $0.start < end } },
            currentPlace: { nil }))
    }
}
#endif
