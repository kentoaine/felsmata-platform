import os
import SwiftUI

/// 端末から読むもの。テストとプレビューでは固定の値に差し替える。
struct DeviceSources {
    var healthMetrics: (_ days: Int) async -> [DailyMetrics]
    var events: (_ from: Date, _ to: Date) -> [BusyInterval]
    var currentPlace: @MainActor () -> PlaceReading?
    /// カレンダーを読めないとき、予定の軸は「ゆとりあり」ではなく「未連携」にする。
    var calendarAvailable: () -> Bool = { true }
    var cycleStarts: (_ now: Date) async -> [String] = { _ in [] }

    static let live = DeviceSources(
        healthMetrics: { days in (try? await HealthReader().metrics(days: days)) ?? [] },
        events: CalendarReader().events,
        currentPlace: { PlaceReader.shared.currentPlace },
        calendarAvailable: { CalendarReader.isAuthorized },
        cycleStarts: { now in (try? await CycleReader().cycleStarts(now: now)) ?? [] })
}

@MainActor
@Observable
final class Store {
    static let sleepNeedMinutes = 450.0
    /// 送れなかった通話の文字起こしを、やり直しのために端末に置いておく時間。
    static let transcriptRetention: TimeInterval = 48 * 3600

    var categories: [TaskCategory] = []
    var tab: AppTab = .home
    var focus: FocusTarget?
    var showsSettings = false
    var cheerCount = 0
    var nowIndex = 0
    var tasks: [TaskItem] = []
    private(set) var completedPageIsFull = false
    var inbox: [InboxItem] = []
    var teamOffers: [TeamTaskDTO] = []
    var timeline: [Slot] = []
    var lifeBlocks: [LifeBlock] = []
    var lifeRoutine = LifeRoutine()

    var profile: ProfileDTO?
    var plan: DayPlanDTO?
    var condition: ConditionEstimate?
    var metrics: [DailyMetrics] = []
    var recentCalls: [CallDTO] = []
    var unfinishedCalls: [TranscriptRecord] = []
    var pendingReviews: [PendingReview] = []
    var activeCall: CallSession?
    var callFeedback: (sessionID: UUID, outcome: CallOutcome)?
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
    @ObservationIgnored private(set) var events: [BusyInterval] = []
    @ObservationIgnored var lookahead = Lookahead()
    /// 歩を作り直している最中のタスク。この間は歩の id が変わるので、チェック・集中・分け直しを受けない。
    @ObservationIgnored var redecomposing: Set<UUID> = []
    @ObservationIgnored private var sentSchedule: LifeBlockSchedule.Plan?
    @ObservationIgnored private var planRequest = 0
    @ObservationIgnored var callScheduleWrite: Task<Void, Never>?
    @ObservationIgnored var sendingEventTasks = false
    @ObservationIgnored private var ouraNights: [OuraNight] = []
    @ObservationIgnored private var lastConditionUpload: ConditionUpload?
    static let logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "store")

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
            lifeBlocks = try database.lifeBlocks()
            lifeRoutine = try database.lifeRoutine()
            await sendEventTasks()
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
        await refreshTeamOffers()
    }

    func calendarChanged(now: Date = .now) async {
        guard let profile else { return }
        let start = Calendar.current.startOfDay(for: now)
        events = sources.events(start, start.addingTimeInterval(TimeInterval(profile.bedtimeMinutes * 60 + 12 * 3600)))
        async let calls: Void = scheduleCalls(now: now)
        await refreshPlan(now: now)
        await calls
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
        do {
            try database.save(metrics)
        } catch {
            Self.logger.error("metrics_save_failed")
        }

        if let upload = ConditionUpload.pending(at: now, metricsTimeZone: calendar.timeZone, estimate: estimate, lastSent: lastConditionUpload) {
            try? await upload.send(using: api) { lastConditionUpload = $0 }
        }
        condition = estimate
        await refreshLookahead(now: now)
        await refreshPlan(now: now)
        await scheduleCalls(now: now)
    }

    func refreshPlan(now: Date = .now) async {
        planRequest += 1
        let request = planRequest
        let body = planRequestBody(now: now)
        guard var day: DayPlanDTO = try? await api.send("POST", "/v1/plan/today", body.input), request == planRequest else { return }
        for i in day.events.indices where body.schedule.events.indices.contains(i) {
            let local = body.schedule.events[i]
            if Timestamp.format(local.start) == Timestamp.format(day.events[i].start),
               Timestamp.format(local.end) == Timestamp.format(day.events[i].end) { day.events[i].title = local.title }
        }
        plan = day
        sentSchedule = body.schedule
        rebuild(now: now)
        await FocusReminders.schedule(plan: day, tasks: taskRows, now: now)
    }

    private func apply(_ response: TasksResponse) {
        categoryRows = response.categories
        taskRows = response.tasks
        completedPageIsFull = response.completedPageIsFull
        rebuild(now: .now)
    }

    func rebuild(now: Date, replaceEmptyTimeline: Bool = false) {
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
        let slots = Timeline.slots(plan: plan, taskTitles: taskTitles, now: now, sentSchedule: sentSchedule, lifeBlocks: lifeBlocks)
        if replaceEmptyTimeline || Timeline.shouldReplaceTimeline(with: slots, planDate: plan.date, now: now) {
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
        guard !redecomposing.contains(taskID), let task = task(taskID), let sub = task.nextSub else { return }
        focus = FocusTarget(taskID: task.id, subID: sub.id)
    }

    @discardableResult
    func toggle(sub subID: UUID, in taskID: UUID) -> Task<Void, Never>? {
        guard !redecomposing.contains(taskID),
              let t = tasks.firstIndex(where: { $0.id == taskID }),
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
        return try await api.send("PATCH", "/v1/steps/\(step.id.uuidString)", ["done": step.done])
    }

    func setCategory(_ category: String, for taskID: UUID) {
        guard let t = tasks.firstIndex(where: { $0.id == taskID }),
              let row = categoryRows.first(where: { $0.name == category }) else { return }
        tasks[t].category = category
        attempt { [self] in
            replace(try await api.send("PATCH", "/v1/tasks/\(taskID.uuidString)", TaskPatch(categoryId: row.id)))
        }
    }

    func addCategory(_ name: String) {
        attempt { [self] in _ = try await createCategory(name) }
    }

    /// 同じ名前があればそれを返し、なければサーバーに作る。返した名前でそのまま選べる。
    func createCategory(_ name: String) async throws -> String {
        if categories.contains(where: { $0.name == name }) { return name }
        let color = TaskMapping.palette[categories.count % TaskMapping.palette.count]
        let created: CategoryDTO = try await api.send("POST", "/v1/categories", ["name": name, "color": color])
        categoryRows.append(created)
        rebuild(now: .now)
        return created.name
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
        guard !redecomposing.contains(taskID) else { return }
        attempt { [self] in
            replace(try await api.send("POST", "/v1/tasks/\(taskID.uuidString)/decompose", [String: String]()))
            await refreshPlan()
        }
    }

    func accept(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
        attempt { [self] in
            replace(try await api.send("PATCH", "/v1/tasks/\(item.id.uuidString)", TaskPatch(status: "open")))
            await refreshPlan()
        }
    }

    func drop(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
        attempt { [self] in
            try await api.delete("/v1/tasks/\(item.id.uuidString)")
            taskRows.removeAll { $0.id == item.id }
        }
    }

    func delete(_ taskID: UUID) {
        tasks.removeAll { $0.id == taskID }
        attempt { [self] in
            try await api.delete("/v1/tasks/\(taskID.uuidString)")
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
}
