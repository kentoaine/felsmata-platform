import SwiftUI

/// 端末から読むもの。テストとプレビューでは固定の値に差し替える。
struct DeviceSources {
    var healthMetrics: (_ days: Int) async -> [DailyMetrics]
    var events: (_ from: Date, _ to: Date) -> [BusyInterval]
    var currentPlace: () -> String?
    /// カレンダーを読めないとき、予定の軸は「ゆとりあり」ではなく「未連携」にする。
    var calendarAvailable: () -> Bool = { true }

    static let live = DeviceSources(
        healthMetrics: { days in (try? await HealthReader().metrics(days: days)) ?? [] },
        events: { CalendarReader().events(from: $0, to: $1) },
        currentPlace: { PlaceReader.shared.currentPlace },
        calendarAvailable: { CalendarReader.isAuthorized })
}

@MainActor
@Observable
final class Store {
    static let sleepNeedMinutes = 450.0

    var categories: [TaskCategory] = []
    var tab: AppTab = .home
    var focus: FocusTarget?
    var showsSettings = false
    var cheerCount = 0
    var nowIndex = 0
    var tasks: [TaskItem] = []
    private(set) var completedPageIsFull = false
    var inbox: [InboxItem] = []
    var timeline: [Slot] = []

    var profile: ProfileDTO?
    var plan: DayPlanDTO?
    var condition: ConditionEstimate?
    var metrics: [DailyMetrics] = []
    var recentCalls: [CallDTO] = []
    var unfinishedCalls: [TranscriptRecord] = []
    var activeCall: CallSession?
    var isLoaded = false
    var failed = false
    var failureNote = ""

    @ObservationIgnored let api: APIClient
    @ObservationIgnored let database: LocalDatabase
    @ObservationIgnored let sources: DeviceSources
    @ObservationIgnored let lifecycleRefresh = LifecycleRefresh()
    @ObservationIgnored private(set) lazy var memory = MemoryIndex(database: database)
    @ObservationIgnored private var categoryRows: [CategoryDTO] = []
    @ObservationIgnored private var taskRows: [TaskDTO] = []
    private typealias StepChange = (id: UUID, done: Bool)
    @ObservationIgnored private var pendingSteps: [UUID: [StepChange]] = [:]
    @ObservationIgnored private var stepSaves: [UUID: Task<Void, Never>] = [:]
    @ObservationIgnored private var events: [BusyInterval] = []
    @ObservationIgnored private var ouraNights: [OuraNight] = []
    @ObservationIgnored private var lastConditionUpload: ConditionUpload?

    init(api: APIClient, database: LocalDatabase, sources: DeviceSources = .live) {
        self.api = api
        self.database = database
        self.sources = sources
    }

    // MARK: - 画面から読む値

    var needsOnboarding: Bool { isLoaded && profile?.onboardedAt == nil }

    var openTasks: [TaskItem] {
        let order = plan?.blocks.compactMap(\.taskId) ?? []
        return tasks.filter { !$0.isDone }.sorted { left, right in
            (order.firstIndex(of: left.id) ?? .max) < (order.firstIndex(of: right.id) ?? .max)
        }
    }

    var nowTask: TaskItem? {
        let list = openTasks
        return list.isEmpty ? nil : list[nowIndex % list.count]
    }

    var nextEvent: BusyInterval? { Timeline.nextEvent(in: events, now: .now) }
    var today: DailyMetrics? { metrics.last { $0.day == Timestamp.day(.now) } }
    var lastCall: CallDTO? { recentCalls.first { $0.endedAt != nil } }

    func task(_ id: UUID) -> TaskItem? {
        tasks.first { $0.id == id }
    }

    func color(for category: String) -> Color {
        categories.first { $0.name == category }?.color ?? Theme.text3
    }

    // MARK: - 読み込み

    func load() async {
        do {
            async let me: MeResponse = api.get("/v1/me")
            async let list: TasksResponse = api.get("/v1/tasks")
            let (meResponse, taskResponse) = try await (me, list)
            profile = meResponse.profile
            apply(taskResponse)
            failed = false
            isLoaded = true
        } catch {
            failed = true
            failureNote = APIClient.Failure.note(for: error)
            return
        }
        await refreshDay()
        await refreshCalls()
    }

    /// 通話の履歴を読み直し、まとめが済んでいないのに端末に記録が残っている通話を拾う。
    func refreshCalls() async {
        recentCalls = ((try? await api.get("/v1/calls")) as CallsResponse?)?.calls ?? recentCalls
        let waiting = recentCalls.filter { $0.endedAt == nil }.map(\.id)
        unfinishedCalls = (try? database.transcripts(callIds: waiting)) ?? []
    }

    /// 健康の値と予定を読み直し、余裕の目安・今日の計画・着信の予定を更新する。
    func refreshDay(now: Date = .now) async {
        guard let profile else { return }
        let calendar = Calendar.current
        let startOfDay = calendar.startOfDay(for: now)
        let awakeFrom = startOfDay.addingTimeInterval(TimeInterval(profile.wakeMinutes * 60))
        let awakeTo = startOfDay.addingTimeInterval(TimeInterval(profile.bedtimeMinutes * 60))
        events = sources.events(startOfDay, awakeTo.addingTimeInterval(12 * 3600))

        let sourcesInUse = profile.metricSources
        if [sourcesInUse.sleep, sourcesInUse.hrv, sourcesInUse.restingHeartRate].contains("oura") {
            let start = Timestamp.day(calendar.date(byAdding: .day, value: -30, to: now) ?? now)
            let response: OuraSleepResponse? = try? await api.get("/v1/oura/sleep?start=\(start)&end=\(Timestamp.day(now))")
            ouraNights = response?.nights ?? ouraNights
        }
        let merged = MetricMerge.merge(apple: await sources.healthMetrics(30), oura: ouraNights, sources: sourcesInUse)
        let day = Timestamp.day(now, calendar: calendar)
        var todayRow = merged.first { $0.day == day } ?? DailyMetrics(day: day)
        if sources.calendarAvailable() {
            let load = ScheduleLoad.measure(events: events, awakeFrom: awakeFrom, awakeTo: awakeTo,
                                            lateFrom: startOfDay.addingTimeInterval(21 * 3600))
            todayRow.fixedMinutes = load.fixedMinutes
            todayRow.freeMinutes = load.freeMinutes
            todayRow.longestFreeMinutes = load.longestFreeMinutes
            todayRow.eventCount = load.eventCount
            todayRow.lateEventCount = load.lateEventCount
            todayRow.longestBusyMinutes = load.longestBusyMinutes
        }

        let stored = (try? database.metrics()) ?? []
        var byDay = Dictionary(uniqueKeysWithValues: stored.map { ($0.day, $0) })
        for row in merged where row.day != day {
            var updated = row
            let old = byDay[row.day]
            updated.freeMinutes = old?.freeMinutes
            updated.fixedMinutes = old?.fixedMinutes
            updated.longestFreeMinutes = old?.longestFreeMinutes
            updated.eventCount = old?.eventCount
            updated.lateEventCount = old?.lateEventCount
            updated.longestBusyMinutes = old?.longestBusyMinutes
            updated.score = old?.score
            updated.sleepScore = old?.sleepScore
            updated.recoveryScore = old?.recoveryScore
            updated.scheduleScore = old?.scheduleScore
            byDay[row.day] = updated
        }
        var history: [DailyMetrics] = []
        for var row in byDay.values.filter({ $0.day < day }).sorted(by: { $0.day < $1.day }) {
            if row.score == nil {
                row.record(ConditionEstimator.estimate(today: row, history: history, sleepNeedMinutes: Self.sleepNeedMinutes))
                byDay[row.day] = row
            }
            history.append(row)
        }
        let estimate = ConditionEstimator.estimate(today: todayRow, history: history, sleepNeedMinutes: Self.sleepNeedMinutes)
        todayRow.record(estimate)
        byDay[day] = todayRow
        metrics = byDay.values.sorted { $0.day < $1.day }
        try? database.save(metrics)

        if let upload = ConditionUpload.pending(at: now, metricsTimeZone: calendar.timeZone, estimate: estimate, lastSent: lastConditionUpload) {
            try? await upload.send(using: api) { lastConditionUpload = $0 }
        }
        condition = estimate
        await refreshPlan(now: now)
        await scheduleCalls(now: now)
    }

    func dayInput(now: Date = .now) -> DayInput {
        DayInput(now: now, events: Array(events.prefix(60)), sleep: metrics.suffix(14).compactMap { row in
            guard let start = row.sleepStart, let end = row.sleepEnd else { return nil }
            return SleepNight(date: row.day, start: start, end: end, asleepMinutes: row.sleepMinutes.map { Int($0) })
        })
    }

    func refreshPlan(now: Date = .now) async {
        guard let day: DayPlanDTO = try? await api.send("POST", "/v1/plan/today", dayInput(now: now)) else { return }
        plan = day
        rebuild(now: now)
        await FocusReminders.schedule(plan: day, taskTitles: Dictionary(uniqueKeysWithValues: taskRows.map { ($0.id, $0.title) }), now: now)
    }

    private func scheduleCalls(now: Date) async {
        guard let profile else { return }
        let timing = CallTiming(outcomes: (try? database.callOutcomes()) ?? [])
        let upcoming = sources.events(now, now.addingTimeInterval(TimeInterval(CallPlanner.busyDays * 24 * 3600)))
        let rules = CallPlanner.rules(profile: profile, events: upcoming, now: now, timing: timing, currentPlace: sources.currentPlace())
        try? await api.send("PUT", "/v1/calls/schedule", rules)
    }

    private func apply(_ response: TasksResponse) {
        categoryRows = response.categories
        taskRows = response.tasks
        completedPageIsFull = response.completedPageIsFull
        rebuild(now: .now)
    }

    private func rebuild(now: Date) {
        categories = categoryRows.map { TaskCategory(serverID: $0.id, name: $0.name, color: Color(hexString: $0.color)) }
        let planned = Set(plan?.blocks.compactMap(\.taskId) ?? [])
        tasks = taskRows.filter { $0.status != "inbox" }
            .map { row in
                var task = TaskMapping.item(row, categories: categoryRows, plannedToday: planned)
                for step in pendingSteps[row.id, default: []] {
                    task.setStep(step.id, done: step.done)
                }
                return task
            }
        inbox = taskRows.filter { $0.status == "inbox" }
            .map { InboxItem(id: $0.id, title: $0.title, symbol: TaskMapping.inboxSymbol(source: $0.source)) }
        guard let plan else { return }
        let taskTitles = Dictionary(uniqueKeysWithValues: taskRows.map { ($0.id, $0.title) })
        let slots = Timeline.slots(plan: plan, taskTitles: taskTitles, now: now)
        if Timeline.shouldReplaceTimeline(with: slots, planDate: plan.date, now: now) {
            timeline = slots
        }
    }

    private func replace(_ task: TaskDTO) {
        mergeTasks([task])
    }

    func mergeTasks(_ rows: [TaskDTO]) {
        for task in rows {
            if let index = taskRows.firstIndex(where: { $0.id == task.id }) {
                taskRows[index] = task
            } else {
                taskRows.append(task)
            }
        }
        rebuild(now: .now)
    }

    @discardableResult
    private func attempt(_ work: @escaping () async throws -> Void) -> Task<Void, Never> {
        Task {
            do {
                try await work()
                failed = false
            } catch {
                failed = true
                rebuild(now: .now)
                await load()
            }
        }
    }

    // MARK: - 操作

    func startFocus(on taskID: UUID) {
        guard let task = task(taskID), let sub = task.nextSub else { return }
        focus = FocusTarget(taskID: task.id, subID: sub.id)
    }

    @discardableResult
    func toggle(sub subID: UUID, in taskID: UUID) -> Task<Void, Never>? {
        guard let t = tasks.firstIndex(where: { $0.id == taskID }),
              let s = tasks[t].subs.firstIndex(where: { $0.id == subID }) else { return nil }
        let done = !tasks[t].subs[s].done
        tasks[t].setStep(subID, done: done)
        if done { cheerCount += 1 }
        pendingSteps[taskID, default: []].append((subID, done))
        if let save = stepSaves[taskID] { return save }
        let save = Task {
            while let step = pendingSteps[taskID]?.first {
                await attempt { [self] in
                    replace(try await saveStep(step, in: taskID))
                    if pendingSteps[taskID]?.isEmpty == true { await refreshPlan() }
                }.value
            }
            pendingSteps[taskID] = nil
            stepSaves[taskID] = nil
        }
        stepSaves[taskID] = save
        return save
    }

    private func saveStep(_ step: StepChange, in taskID: UUID) async throws -> TaskDTO {
        defer { pendingSteps[taskID]?.removeFirst() }
        return try await api.send("PATCH", "/v1/steps/\(step.id.uuidString.lowercased())", ["done": step.done])
    }

    func setCategory(_ category: String, for taskID: UUID) {
        guard let t = tasks.firstIndex(where: { $0.id == taskID }),
              let row = categoryRows.first(where: { $0.name == category }) else { return }
        tasks[t].category = category
        attempt { [self] in
            replace(try await api.send("PATCH", "/v1/tasks/\(taskID.uuidString.lowercased())", TaskPatch(categoryId: row.id)))
        }
    }

    func addCategory(_ name: String) {
        guard !categories.contains(where: { $0.name == name }) else { return }
        let color = TaskMapping.palette[categories.count % TaskMapping.palette.count]
        attempt { [self] in
            let created: CategoryDTO = try await api.send("POST", "/v1/categories", ["name": name, "color": color])
            categoryRows.append(created)
            rebuild(now: .now)
        }
    }

    func add(title: String, minutes: Int = 25, category: String? = nil) {
        let calendar = Calendar.current
        let endOfToday = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: .now))?.addingTimeInterval(-60)
        let categoryID = categoryRows.first { $0.name == category }?.id
        attempt { [self] in
            replace(try await api.send("POST", "/v1/tasks", NewTaskInput(title: title, categoryId: categoryID, dueAt: endOfToday, minutes: minutes)))
            await refreshPlan()
        }
    }

    func decompose(_ taskID: UUID) {
        attempt { [self] in
            replace(try await api.send("POST", "/v1/tasks/\(taskID.uuidString.lowercased())/decompose", [String: String]()))
            await refreshPlan()
        }
    }

    func accept(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
        attempt { [self] in
            replace(try await api.send("PATCH", "/v1/tasks/\(item.id.uuidString.lowercased())", TaskPatch(status: "open")))
            await refreshPlan()
        }
    }

    func drop(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
        attempt { [self] in
            try await api.delete("/v1/tasks/\(item.id.uuidString.lowercased())")
            taskRows.removeAll { $0.id == item.id }
        }
    }

    func delete(_ taskID: UUID) {
        tasks.removeAll { $0.id == taskID }
        attempt { [self] in
            try await api.delete("/v1/tasks/\(taskID.uuidString.lowercased())")
            taskRows.removeAll { $0.id == taskID }
            await refreshPlan()
        }
    }

    func update(_ patch: ProfilePatch) async throws {
        let response: MeResponse = try await api.send("PUT", "/v1/me", patch)
        profile = response.profile
        categoryRows = response.categories
        rebuild(now: .now)
    }

    func startCall(_ kind: CallKind = .manual, callKitID: UUID? = nil) {
        guard activeCall == nil else { return }
        let session = CallSession(kind: kind, store: self, callKitID: callKitID)
        activeCall = session
        Task { await session.start() }
    }

    func resumeCall(_ record: TranscriptRecord) {
        guard activeCall == nil else { return }
        let session = CallSession(resuming: record, store: self)
        activeCall = session
        Task { await session.finish() }
    }

    func callEndedBySystem(_ callKitID: UUID) {
        guard let session = activeCall, session.owns(callKitID: callKitID) else { return }
        Task { await session.hangUp() }
    }

    func recordCallOutcome(kind: CallKind, answered: Bool) {
        try? database.record(CallOutcome(at: .now, kind: kind.rawValue, answered: answered, place: sources.currentPlace()))
    }
}
