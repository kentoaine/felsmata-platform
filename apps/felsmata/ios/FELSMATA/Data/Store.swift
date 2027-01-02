import os
import SwiftUI

@MainActor
@Observable
final class Store {
    static let sleepNeedMinutes = 450.0
    /// 送れなかった通話の文字起こしを、やり直しのために端末に置いておく時間。
    static let transcriptRetention: TimeInterval = 48 * 3600

    var categories: [TaskCategory] = []
    var tab: AppTab = .home
    let morningTimeline: MorningTimelineModel
    let reminderAccess = ReminderAccess()
    let callPrompts: CallPrompts
    @ObservationIgnored private(set) lazy var placeSuggestions = PlaceSuggestions(owner: database.owner)
    @ObservationIgnored private(set) lazy var replies = DayReplies(owner: database.owner)
    @ObservationIgnored private(set) lazy var questionNotices = QuestionNotices(owner: database.owner)
    var showsConfirmations = false
    let focusTracker: FocusTracker
    var focusStartNotice: String?
    var focus: FocusTarget? { focusTracker.session?.target }
    var savingFocusAction = false
    var showsSettings = false
    var showsCapacity = false
    var showsAIIntroduction = false
    /// 同意を確かめたあとに続ける通話。確かめるだけのときは持たない。
    var callAfterAIIntroduction: CallKind?
    var cheerCount = 0
    var tasks: [TaskItem] = []
    private(set) var completedPageIsFull = false
    var inbox: [InboxItem] = []
    var teamOffers: [TeamTaskDTO] = []
    var timeline: [Slot] = []
    var lifeBlocks: [LifeBlock] = []
    var lifeRoutine = LifeRoutine()

    var profile: ProfileDTO? {
        didSet {
            updateFocusPlaceAccess()
            if profile?.allowsAdditionalAI != true || oldValue?.userId != profile?.userId {
                intake.firstReview = nil
            }
            if profile?.allowsAdditionalAI == false { introduction.abandon() }
        }
    }
    var plan: DayPlanDTO?
    var planFailed = false
    var condition: ConditionEstimate?
    var metrics: [DailyMetrics] = []
    var recentCalls: [CallDTO] = []
    var summarizingCallIDs: Set<String> = []
    var unfinishedCalls: [TranscriptRecord] = []
    var unconfirmedAgreements: [UnconfirmedAgreements] = []
    var pendingReviews: [PendingReview] = []
    var activeCall: CallSession?
    var progressRead: (owner: UUID, at: Date)?
    var progressDestination: ProgressDestination?
    #if DEBUG
    var sampleReminder: FocusReminders.Reminder?
    #endif
    var callFeedback: (sessionID: UUID, outcome: CallOutcome)?
    var isLoaded = false
    var failed = false
    var failureNote = ""

    @ObservationIgnored let api: APIClient
    @ObservationIgnored let database: LocalDatabase
    @ObservationIgnored let sources: DeviceSources
    @ObservationIgnored let lifecycleRefresh = LifecycleRefresh()
    @ObservationIgnored private(set) lazy var agentConnections = AgentConnections(api: api)
    @ObservationIgnored private(set) lazy var introduction = IntroductionTalk(store: self)
    let intake = ContextIntake()
    @ObservationIgnored private(set) lazy var memory = MemoryIndex(database: database)
    @ObservationIgnored private var categoryRows: [CategoryDTO] = []
    @ObservationIgnored private(set) var taskRows: [TaskDTO] = [] { didSet { planRequest += 1 } }
    @ObservationIgnored var taskListUpdate: Task<Void, Never>?
    @ObservationIgnored private var pendingProgress: [UUID: [TaskProgress]] = [:]
    @ObservationIgnored private var progressSaves: [UUID: Task<Void, Never>] = [:]
    @ObservationIgnored private(set) var events: [BusyInterval] = [] {
        didSet { if database.owner != nil { PlaceReader.shared.calendarChanged(in: self) } }
    }
    @ObservationIgnored var lookahead = Lookahead()
    var editingTrees: Set<UUID> = []
    @ObservationIgnored var sentSchedule: LifeBlockSchedule.Plan?
    @ObservationIgnored var planRequest = 0
    @ObservationIgnored var callScheduleWrite: Task<Bool, Never>?
    @ObservationIgnored var schedulingStopped = false {
        didSet {
            guard schedulingStopped else { return }
            callPrompts.retry.cancel()
            placeSuggestions.clear()
            Task { await questionNotices.update(nil, task: nil, hours: nil, now: sources.now()) }
        }
    }
    @ObservationIgnored var sendingEventTasks = false
    @ObservationIgnored private var ouraNights: [OuraNight] = []
    @ObservationIgnored var recoverySync = RecoverySync()
    var planningReads = 0
    private(set) var dayReads = 0
    static let logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "store")

    init(api: APIClient, database: LocalDatabase, sources: DeviceSources = .live,
         morningTimeline: MorningTimelineModel? = nil) {
        self.morningTimeline = morningTimeline ?? MorningTimelineModel()
        self.api = api
        callPrompts = CallPrompts(owner: database.owner)
        focusTracker = FocusTracker(api: api, owner: database.owner)
        self.database = database
        self.sources = sources
        focusTracker.placeAccess = { [weak self] in self?.focusPlaceAccess ?? .denied }
    }

    var needsOnboarding: Bool { isLoaded && profile?.onboardedAt == nil }

    func task(_ id: UUID) -> TaskItem? { tasks.first { $0.id == id } }

    func color(for category: String) -> Color {
        categories.first { $0.name == category }?.color ?? Theme.text3
    }

    // MARK: - 読み込み

    func load() async {
        sendReactions()
        if reminderAccess.status == nil { await updateReminderAccess() }
        await updateTaskList { [self] in await loadTaskList() }
        guard isLoaded, !failed, !Task.isCancelled else { return }
        await refreshDay()
        await refreshCalls()
        await refreshTeamOffers()
        await refreshContext()
    }

    private func loadTaskList() async {
        do {
            lifeBlocks = try database.lifeBlocks()
            lifeRoutine = try database.lifeRoutine()
            await sendEventTasks()
            async let me: MeResponse = api.get("/v1/me")
            async let list: TasksResponse = api.get("/v1/tasks")
            let (meResponse, taskResponse) = try await (me, list)
            profile = meResponse.profile
            apply(taskResponse, now: sources.now())
            failed = false
            isLoaded = true
            restoreFocus()
        } catch {
            failed = true
            failureNote = APIClient.Failure.note(for: error)
        }
    }

    func calendarChanged(now: Date = .now) async {
        guard profile != nil else { return }
        readPlanCalendar(now: now)
        await refreshPlan(now: now, syncCalls: false)
        await scheduleCalls(now: now)
    }

    func readPlanCalendar(now: Date) {
        guard let profile else { return }
        let start = Calendar.current.startOfDay(for: now)
        events = sources.events(start, start.addingTimeInterval(TimeInterval(profile.bedtimeMinutes * 60 + 12 * 3600)))
        refreshFutureBusy(now: now)
    }

    /// 健康の値と予定を読み直し、余裕の目安・今日の計画・着信の予定を更新する。
    func refreshDay(now: Date? = nil) async {
        guard let profile else { return }
        dayReads += 1
        defer { dayReads -= 1 }
        let now = now ?? sources.now()
        let calendar = Timestamp.localCalendar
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
        guard !Task.isCancelled, !schedulingStopped, self.profile?.userId == profile.userId,
              self.profile?.metricSources == sourcesInUse else { return }
        let day = Timestamp.day(now, calendar: calendar)
        var todayRow = merged.first { $0.day == day } ?? DailyMetrics(day: day)
        todayRow.recordSources(sourcesInUse)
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
        let estimates = RecoveryEstimates(row: todayRow, history: history, at: now)
        todayRow.record(estimates.daily)
        byDay[day] = todayRow
        metrics = byDay.values.sorted { $0.day < $1.day }
        do {
            try database.save(metrics)
        } catch {
            Self.logger.error("metrics_save_failed")
        }

        await updateCondition(estimates.daily, at: now, displaying: estimates.current)
        guard !Task.isCancelled, !schedulingStopped else { return }
        await refreshLookahead(now: now)
        await refreshPlan(now: now, syncCalls: false)
        await scheduleCalls(now: now)
    }

    func clearPlannedPlaces() {
        stopSharingPlaces()
        planRequest += 1
        sentSchedule?.currentPlace = nil
        events = events.map { source in
            var event = source
            event.place = nil
            return event
        }
        if var day = plan {
            for i in day.blocks.indices { day.blocks[i].where = nil }
            plan = day
        }
        for i in timeline.indices { timeline[i].place = nil }
    }

    func apply(_ response: TasksResponse, now: Date) {
        progressRead = profile.map { ($0.userId, now) }
        categoryRows = response.categories
        taskRows = response.tasks
        completedPageIsFull = response.completedPageIsFull
        rebuild(now: now)
    }

    func rebuild(now: Date, replaceEmptyTimeline: Bool = false) {
        categories = categoryRows.map(\.category)
        let planned = Set(plan?.blocks.compactMap(\.taskId) ?? [])
        tasks = taskRows.filter { $0.status != "inbox" }
            .map { row in
                var task = TaskMapping.item(row, categories: categoryRows, plannedToday: planned)
                for change in pendingProgress[row.id, default: []] {
                    change.apply(to: &task)
                }
                return task
            }
        inbox = taskRows.compactMap(TaskMapping.inboxItem)
        guard let plan = displayedPlan(at: now) else { return }
        let slots = Timeline.slots(plan: plan, tasks: taskRows, now: now, sentSchedule: sentSchedule, lifeBlocks: lifeBlocks)
        if replaceEmptyTimeline || Timeline.shouldReplaceTimeline(with: slots, planDate: plan.date, now: now) {
            timeline = slots
        }
    }

    func mergeTasks(_ rows: [TaskDTO]) {
        for task in rows {
            if let index = taskRows.firstIndex(where: { $0.id == task.id }) {
                taskRows[index] = task
            } else {
                taskRows.append(task)
            }
        }
        rebuild(now: sources.now())
    }

    func removeTask(_ id: UUID) {
        taskRows.removeAll { $0.id == id }
        rebuild(now: sources.now())
    }

    @discardableResult
    private func attempt(_ work: @escaping () async throws -> Void) -> Task<Void, Never> {
        Task {
            do {
                try await work()
                failed = false
            } catch {
                failed = true
                rebuild(now: sources.now())
                await load()
            }
        }
    }

    // MARK: - 操作

    @discardableResult
    func toggle(action nodeID: UUID, in taskID: UUID) -> Task<Void, Never>? {
        guard let task = task(taskID), let node = task.actions.first(where: { $0.id == nodeID }),
              !task.isDone || node.done else { return nil }
        return changeProgress(.action(nodeID, !node.done), in: taskID)
    }

    func waitForProgress(in taskID: UUID) async { await progressSaves[taskID]?.value }

    func changeProgress(_ change: TaskProgress, in taskID: UUID) -> Task<Void, Never>? {
        guard !editingTrees.contains(taskID), let index = tasks.firstIndex(where: { $0.id == taskID }) else { return nil }
        change.apply(to: &tasks[index])
        if change.isCompletion { cheerCount += 1 }
        pendingProgress[taskID, default: []].append(change)
        if let save = progressSaves[taskID] { return save }
        let save = Task {
            while let progress = pendingProgress[taskID]?.first {
                await attempt { [self] in
                    mergeTasks([try await saveProgress(progress, in: taskID)])
                    if pendingProgress[taskID]?.isEmpty == true { await refreshPlan() }
                }.value
            }
            pendingProgress[taskID] = nil
            progressSaves[taskID] = nil
        }
        progressSaves[taskID] = save
        return save
    }

    private func saveProgress(_ progress: TaskProgress, in taskID: UUID) async throws -> TaskDTO {
        defer { pendingProgress[taskID]?.removeFirst() }
        return try await progress.save(in: taskID, api: api)
    }

    func createCategory(_ text: String) async throws -> TaskCategory {
        guard let name = TaskField.category.validated(text) else {
            throw APIClient.Failure.server(status: 400, code: "invalid_input")
        }
        if let existing = categories.first(where: { $0.name == name }) { return existing }
        let color = Theme.categoryPalette[categories.count % Theme.categoryPalette.count]
        let created: CategoryDTO = try await api.send("POST", "/v1/categories", ["name": name, "color": color])
        if let existing = categories.first(where: { $0.serverID == created.id }) { return existing }
        categoryRows.append(created)
        rebuild(now: sources.now())
        return created.category
    }

    func accept(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
        attempt { [self] in try await reply(to: item, accept: true) }
    }

    func drop(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
        attempt { [self] in try await reply(to: item, accept: false) }
    }

    func reply(to item: InboxItem, accept: Bool) async throws {
        if accept {
            mergeTasks([try await api.send("PATCH", "/v1/tasks/\(item.id.uuidString)", TaskPatch(status: "open"))])
            await refreshPlan()
        } else {
            try await api.delete("/v1/tasks/\(item.id.uuidString)")
            removeTask(item.id)
        }
    }

    func delete(_ taskID: UUID) {
        tasks.removeAll { $0.id == taskID }
        attempt { [self] in
            try await api.delete("/v1/tasks/\(taskID.uuidString)")
            removeTask(taskID)
            await refreshPlan()
        }
    }

    func update(_ patch: ProfilePatch, now: Date = .now) async throws {
        let response: MeResponse = try await api.send("PUT", "/v1/me", patch)
        profile = response.profile
        categoryRows = response.categories
        rebuild(now: now)
        if patch.aiConsent != nil { await calendarChanged(now: now) }
    }
}
