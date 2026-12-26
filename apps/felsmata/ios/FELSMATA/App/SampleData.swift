#if DEBUG
import Foundation

/// サーバーなしで画面と Store を動かすための、メモリ上の代役。起動引数 `-sampleData` とテストで使う。
actor SampleServer {
    private var profile: ProfileDTO
    private var categories: [CategoryDTO]
    private var tasks: SampleTasks
    private var context: SampleContext
    private var connections: [McpConnection]
    private var introduction: SampleIntroduction?
    private var memories: [MemoryDTO] = []
    private(set) var recordings: [FocusSessionLog.Entry] = []
    private(set) var requests: [String] = []
    let now: Date
    private var offline: Bool
    private var planner: SamplePlanner?
    private var evening: PendingReview?

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(Timestamp.format(date))
        }
        return encoder
    }()

    /// 場面を渡さないときは、`decision` を返さないサーバーとして答える。
    init(now: Date = .now, onboarded: Bool = true, offline: Bool = false, scene: SampleScene? = nil, demo: SampleCalls? = nil) {
        planner = scene.map { SamplePlanner(scene: $0) }
        self.now = now
        self.offline = offline
        connections = [
            McpConnection(id: UUID(), clientName: "資料を探す AI", redirectHost: "research.example",
                          createdAt: now.addingTimeInterval(-300), lastUsedAt: now, lastScheduleReadAt: nil,
                          canPrepare: true, canQueuePreparation: true, canIntroduce: scene == .firstPlan || !onboarded ? true : nil),
            McpConnection(id: UUID(), clientName: "仕事の AI", redirectHost: "work.example",
                          createdAt: now.addingTimeInterval(-172_800), lastUsedAt: now, lastScheduleReadAt: now.addingTimeInterval(-600), canPrepare: false),
            McpConnection(id: UUID(), clientName: "読書の AI", redirectHost: "reading.example",
                          createdAt: now.addingTimeInterval(-259_200), lastUsedAt: now, lastScheduleReadAt: now.addingTimeInterval(-172_800)),
        ]
        let user = UUID()
        profile = ProfileDTO(userId: user, displayName: "", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 450,
                             morningCallMinutes: 480, eveningCallMinutes: 1320, metricSources: MetricSources(),
                             onboardedAt: onboarded ? Timestamp.format(now) : nil)
        let names = ["FELSMATA", "Lab", "Home work", "読書"]
        let groups = names.enumerated().map { CategoryDTO(id: UUID(), name: $1, color: Theme.categoryPalette[$0], position: $0) }
        categories = groups
        tasks = SampleTasks(now: now, categories: groups, scene: scene)
        if demo != nil { profile.ringForCalls = true }
        if demo == .evening || demo == .recovered, let task = tasks.rows.first {
            evening = SampleCalls.eveningReview(for: task, now: now, recovered: demo == .recovered)
        }
        let previous = scene == .firstPlan ? MemoryDTO(id: UUID(), kind: "long", body: "紙にメモする", contextKind: "way") : nil
        if let previous { memories = [previous] }
        context = SampleContext(now: now, previous: previous)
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
        func index(of id: String) -> Int? { tasks.rows.firstIndex { $0.id == UUID(uuidString: id) } }

        switch (method, parts.dropFirst().first, parts.count) {
        case ("GET", "mcp", 3) where parts[2] == "connections":
            return try reply(McpConnectionsResponse(serverUrl: "https://sample.invalid/mcp", connections: connections))
        case ("POST", "mcp", 3) where parts[2] == "introductions":
            let input = try APIClient.decoder.decode([String: UUID].self, from: body)
            guard profile.allowsAdditionalAI,
                  connections.contains(where: { $0.id == input["connectionId"] && $0.canIntroduce == true }) else {
                return try reply(["error": "insufficient_scope"], status: 403)
            }
            if introduction?.phase != "ready" { introduction = SampleIntroduction(now: now) }
            return try reply(introduction)
        case (_, "mcp", 4) where parts[2] == "introductions":
            guard let id = UUID(uuidString: parts[3]), introduction?.id == id else {
                return try reply(["error": "introduction_inactive"], status: 404)
            }
            if method == "DELETE" {
                introduction = nil
                return try reply([String: String](), status: 204)
            }
            if method == "PATCH" { try introduction?.answer(body, tasks: &tasks, memories: &memories) }
            return try reply(introduction)
        case ("GET", "memories", 2):
            return try reply(MemoriesResponse(memories: memories))
        case ("DELETE", "memories", 3):
            memories.removeAll { $0.id == UUID(uuidString: parts[2]) }
            return try reply([String: String](), status: 204)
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
                var ringForCalls: Bool?
                var aiConsent: AIConsent?
            }
            let patch = try JSONDecoder().decode(Patch.self, from: body)
            let keys = try JSONSerialization.jsonObject(with: body) as? [String: Any]
            if keys?["morningCallMinutes"] != nil { profile.morningCallMinutes = patch.morningCallMinutes }
            if let automatic = patch.morningCallAuto { profile.morningCallAuto = automatic }
            if keys?["eveningCallMinutes"] != nil { profile.eveningCallMinutes = patch.eveningCallMinutes }
            if let automatic = patch.eveningCallAuto { profile.eveningCallAuto = automatic }
            profile.ringForCalls = patch.ringForCalls ?? profile.ringForCalls
            profile.displayName = patch.displayName ?? profile.displayName
            profile.bedtimeMinutes = patch.bedtimeMinutes ?? profile.bedtimeMinutes
            profile.wakeMinutes = patch.wakeMinutes ?? profile.wakeMinutes
            if patch.onboarded == true { profile.onboardedAt = Timestamp.format(now) }
            if let consent = patch.aiConsent {
                profile.aiConsentVersion = consent.version
                profile.aiConsentAt = consent.enabled ? Timestamp.format(now) : nil
            }
            return try reply(MeResponse(profile: profile, categories: categories))
        case ("GET", "context", 2):
            return try reply(ContextResponse(pending: context.pending, accepted: context.rows.filter { $0.status == "accepted" }))
        case ("POST", "context", 4) where parts[3] == "reply":
            let input = try APIClient.decoder.decode(ContextReplyInput.self, from: body)
            guard let id = UUID(uuidString: parts[2]) else { return try reply(["error": "invalid_input"], status: 400) }
            let result = context.reply(id, input)
            guard let row = result.row else {
                return try reply(["error": result.refusal], status: result.refusal == "context_not_found" ? 404 : 422)
            }
            if row.status == "accepted", let change = row.replacement, change.target == .memory,
               let index = memories.firstIndex(where: { $0.id == change.id }) {
                memories[index] = MemoryDTO(id: UUID(), kind: "long", body: row.statement, contextKind: "way")
            }
            return try reply(row)
        case ("POST", "ingestions", 2):
            let input = try APIClient.decoder.decode(IngestionInput.self, from: body)
            return try reply(context.ingest(input) { tasks.create($0) })
        case ("GET", "task-kinds", 2):
            return try reply(SampleTasks.kinds)
        case ("GET", "task-weights", 2):
            return try reply(TaskWeightsResponse(weights: []))
        case ("POST", "categories", 2):
            struct Input: Decodable { let name: String; let color: String }
            let input = try APIClient.decoder.decode(Input.self, from: body)
            if let existing = categories.first(where: { $0.name == input.name }) { return try reply(existing, status: 201) }
            let category = CategoryDTO(id: UUID(), name: input.name, color: input.color, position: categories.count)
            categories.append(category)
            return try reply(category, status: 201)
        case ("GET", "tasks", 2):
            return try reply(TasksResponse(categories: categories, tasks: tasks.rows))
        case ("POST", "tasks", 2):
            let input = try APIClient.decoder.decode(NewTaskInput.self, from: body)
            return try reply(tasks.create(input), status: 201)
        case ("POST", "tasks", 6) where parts[3] == "questions" && parts[5] == "answer":
            guard let found = index(of: parts[2]), let id = UUID(uuidString: parts[4]) else {
                return try reply(["error": "task_not_found"], status: 404)
            }
            struct Input: Decodable { let option: Int?; let dismiss: Bool? }
            let input = try APIClient.decoder.decode(Input.self, from: body)
            do {
                try tasks.answer(id, at: found, option: input.option, dismiss: input.dismiss)
                return try reply(tasks.rows[found])
            } catch APIClient.Failure.server(let status, let code) {
                return try reply(["error": code], status: status)
            }
        case ("GET", "tasks", 3), ("PATCH", "tasks", 3), ("DELETE", "tasks", 3), ("POST", "tasks", 4):
            guard let found = index(of: parts[2]) else { return try reply(["error": "task_not_found"], status: 404) }
            if method == "DELETE" {
                tasks.remove(at: found)
                return try reply([String: String](), status: 204)
            }
            if method == "PATCH" { tasks.update(at: found, patch: try APIClient.decoder.decode(TaskPatch.self, from: body)) }
            if method == "POST" {
                guard tasks.rows[found].status == "open" else { return try reply(["error": "task_changed"], status: 409) }
                if parts.last == "decompose" {
                    struct Input: Decodable { let assumptions: [String]? }
                    let input = try APIClient.decoder.decode(Input.self, from: body)
                    tasks.decompose(at: found, assumptions: input.assumptions)
                }
                if parts.last == "nodes" {
                    let input = try APIClient.decoder.decode(NewTaskNode.self, from: body)
                    do {
                        try tasks.add(input, at: found)
                    } catch APIClient.Failure.server(let status, let code) {
                        return try reply(["error": code], status: status)
                    }
                    return try reply(tasks.rows[found], status: 201)
                }
            }
            return try reply(tasks.rows[found])
        case ("PATCH", "nodes", 3), ("DELETE", "nodes", 3):
            let patch = method == "DELETE" ? nil : try APIClient.decoder.decode(TaskNodePatch.self, from: body)
            do {
                guard let id = UUID(uuidString: parts[2]), let task = try tasks.changeNode(id, patch: patch) else {
                    return try reply(["error": "node_not_found"], status: 404)
                }
                if method == "DELETE" { return try reply([String: String](), status: 204) }
                return try reply(task)
            } catch APIClient.Failure.server(let status, let code) {
                return try reply(["error": code], status: status)
            }
        case ("POST", "focus-sessions", 2):
            recordings.append(try APIClient.decoder.decode(FocusSessionLog.Entry.self, from: body))
            return try reply(["id": UUID()], status: 201)
        case ("POST", "plan", 3):
            return try reply(tasks.plan(for: try APIClient.decoder.decode(SamplePlanner.Input.self, from: body), planner: planner))
        case ("POST", "questions", 4) where parts[2] == SamplePlanner.question:
            struct Input: Decodable { let optionId: String; let day: SamplePlanner.Input }
            struct Answered: Encodable { let plan: DayPlanDTO; let changed: String; let structured: ContextItemDTO.Structured? }
            let input = try APIClient.decoder.decode(Input.self, from: body)
            planner?.answered = true
            let weekly = input.optionId == "weekly"
            let day = Timestamp.planCalendar.component(.weekday, from: now)
            return try reply(Answered(plan: tasks.plan(for: input.day, planner: planner),
                                      changed: weekly ? "来週から、この時間に作業を置かない" : "来週はこの時間も使う",
                                      structured: weekly ? .init(weekdays: [day], startMinute: 645, endMinute: 735) : nil))
        case ("PUT", "calls", 3):
            return try reply(["calls": [String]()])
        case ("POST", "calls", 3) where parts.last == "not-started":
            return try reply(["next": SampleCalls.next(for: body)])
        case ("GET", "calls", 3) where parts.last == "pending":
            return try reply(PendingReviewsResponse(calls: [evening].compactMap { $0 }))
        case ("POST", "calls", 4) where parts.last == "apply":
            struct Review: Decodable { let acceptedIds: [UUID] }
            let selection = try JSONDecoder().decode(Review.self, from: body)
            if let evening, evening.call.id == UUID(uuidString: parts[2]) {
                for item in evening.items where selection.acceptedIds.contains(item.id) {
                    guard let task = item.detail.taskId, let index = tasks.rows.firstIndex(where: { $0.id == task }),
                          let at = item.detail.startAt.flatMap(Timestamp.parse) else { continue }
                    tasks.update(at: index, patch: .start(at))
                }
                self.evening = nil
            }
            return try reply(["applied": selection.acceptedIds.count])
        case ("GET", "calls", 2):
            return try reply(CallsResponse(calls: [CallDTO(id: UUID(), kind: "morning", startedAt: now.addingTimeInterval(-7200),
                                                           endedAt: now.addingTimeInterval(-6960), summary: "")]))
        default:
            return try reply([String: String](), status: 204)
        }
    }

}

enum SampleData {
    private static func calendarEvents(now: Date) -> [BusyInterval] {
        func at(_ minutes: Int) -> Date { now.addingTimeInterval(TimeInterval(minutes * 60)) }
        return [BusyInterval(start: at(-60), end: at(-5), title: "講義"),
                BusyInterval(start: at(30), end: at(90), title: "チームMTG"),
                BusyInterval(start: at(300), end: at(420), title: "実験")]
    }

    /// 60 日ぶんの、それらしく揺れる健康の値。
    static func metrics(now: Date = .now, days: Int = 60, calendar: Calendar = Timestamp.localCalendar) -> [DailyMetrics] {
        var state: UInt64 = 42
        func noise() -> Double {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Double(state >> 33) / Double(1 << 31) - 0.5
        }
        return (0..<days).reversed().compactMap { offset -> DailyMetrics? in
            guard let date = calendar.date(byAdding: .day, value: -offset, to: calendar.startOfDay(for: now)) else { return nil }
            let slept = 385 + noise() * 110
            let start = date.addingTimeInterval((0.8 + noise() * 0.9) * 3600)
            return DailyMetrics(day: Timestamp.day(date, calendar: calendar), sleepMinutes: slept, deepMinutes: 70 + noise() * 30, remMinutes: 95 + noise() * 30,
                                sleepStart: start, sleepEnd: start.addingTimeInterval((slept + 25) * 60),
                                hrv: 55 + noise() * 18, restingHeartRate: 58 + noise() * 7, respiratoryRate: 14.2 + noise() * 1.4)
        }
    }

    @MainActor
    static func store(onboarded: Bool = true, offline: Bool = false) -> Store? {
        store(server: SampleServer(onboarded: onboarded, offline: offline))
    }

    @MainActor
    static func store(scene: SampleScene, onboarded: Bool = true, demo: SampleCalls? = nil) -> Store? {
        let now = scene.now()
        let store = store(server: SampleServer(now: now, onboarded: onboarded, scene: scene, demo: demo), scene: scene)
        if let demo, demo != .prompts { store?.callPrompts.choose(.normal) }
        if scene == .tired { store?.replies.feel(.tired(at: now), now: now) }
        return store
    }

    @MainActor
    static func store(server: SampleServer, scene: SampleScene? = nil) -> Store? {
        guard let database = try? LocalDatabase(path: nil), let url = URL(string: "https://sample.invalid") else { return nil }
        let api = APIClient(baseURL: url, accessToken: { "sample" }, transport: {
            try await server.respond(to: $0)
        })
        let events = scene?.events(now: server.now) ?? calendarEvents(now: server.now)
        let offset = server.now.timeIntervalSinceNow
        return Store(api: api, database: database, sources: DeviceSources(
            healthMetrics: { days in
                scene?.metrics(now: server.now, days: max(days, 60)) ?? metrics(now: server.now, days: max(days, 60))
            },
            events: { start, end in events.filter { $0.end > start && $0.start < end } },
            currentPlace: { nil },
            now: { Date.now.addingTimeInterval(offset) },
            sharedInbox: ProcessInfo.processInfo.arguments.contains("-sampleData") ? .standard : nil))
    }
}
#endif
