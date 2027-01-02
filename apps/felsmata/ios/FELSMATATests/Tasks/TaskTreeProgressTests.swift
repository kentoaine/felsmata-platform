import Foundation
import Testing
@testable import FELSMATA

struct TaskTreeProgressTests {
    @Test func absoluteCorrectionIsNeverDiscountedTwice() throws {
        let task = UUID()
        var node = TaskNode(id: UUID(), title: "工程", isAction: true, position: 0, minutes: 25, progressPercent: 50)
        #expect(node.remainingEstimate(nil, in: task) == 13)
        var note = ProgressNote(task: task, node: node)
        note.remaining = 8
        #expect(node.remainingEstimate(note, in: task) == 8)
        #expect(node.remainingEstimate(note, in: UUID()) == 13)
        node.progressPercent = 75
        #expect(node.remainingEstimate(note, in: task) == 7)
        node.doneAt = .now
        #expect(node.remainingEstimate(note, in: task) == 0)
    }

    @Test func localWaitIsReversibleAndErasedWithDeviceData() throws {
        let db = try LocalDatabase(path: nil, owner: UUID())
        let node = TaskNode(id: UUID(), title: "工程", isAction: true, position: 0)
        var note = ProgressNote(task: UUID(), node: node)
        note.waiting = "資料待ち"
        try db.recordProgress(note)
        #expect(try db.progressNotes()[node.id] == note)
        note.waiting = nil
        try db.recordProgress(note)
        #expect(try db.progressNotes().isEmpty)
        note.remaining = 12
        try db.recordProgress(note)
        try db.eraseAll()
        #expect(try db.progressNotes().isEmpty)
    }

    @Test func noReportIsNotAnAccomplishmentAndDayChangesAtFour() throws {
        let task = UUID()
        var node = TaskNode(id: UUID(), title: "工程", isAction: true, position: 0, progressPercent: 50)
        #expect(!node.reported(on: "2026-01-01", in: task, note: nil))
        var note = ProgressNote(task: task, node: node)
        note.reportedAt = try #require(Timestamp.parse("2026-01-01T18:59:59Z"))
        #expect(node.reported(on: "2026-01-01", in: task, note: note))
        node.doneAt = try #require(Timestamp.parse("2026-01-01T19:00:00Z"))
        #expect(!node.reported(on: "2026-01-01", in: task, note: note))
        #expect(node.reported(on: "2026-01-02", in: task, note: note))
    }
}

@MainActor
struct ProgressDeliveryTests {
    private let owner = UUID()
    private let node = TaskNode(id: UUID(), title: "工程", isAction: true, position: 0, progressPercent: 50)
    private let task = UUID()

    private func fixture() throws -> (Store, TaskDTO, Date) {
        let sample = try #require(SampleData.store())
        let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" },
                            transport: { _ in throw URLError(.notConnectedToInternet) })
        let now = try #require(Timestamp.parse("2026-01-01T01:00:00Z"))
        var sources = sample.sources
        sources.now = { now }
        let store = Store(api: api, database: try LocalDatabase(path: nil), sources: sources)
        store.profile = ProfileDTO(userId: owner, displayName: "", lifeContext: "", bedtimeMinutes: 1380,
                                   wakeMinutes: 420, metricSources: MetricSources(), onboardedAt: Timestamp.format(now))
        let row = TaskDTO(id: task, title: "作業", goal: "", plannedAt: now.addingTimeInterval(86400),
                          load: "normal", status: "open", source: "manual", createdAt: now, fmTaskNodes: [node])
        store.apply(.init(categories: [], tasks: [row]), now: now)
        return (store, row, now)
    }

    @Test func eveningKeepsUnfinishedHeadingsBeforeTomorrowsSlideContent() async throws {
        try await ProgressDestination.$enabled.withValue(true) {
            let store = try #require(SampleData.store(scene: .night, demo: .evening))
            await store.load()
            SampleCalls.evening.present(in: store)
            let session = try #require(store.activeCall)
            store.closeCall(session)
            let now = store.sources.now()
            let task = try #require(store.tasks.first { $0.title == "発表資料の作成" })
            #expect(task.plannedAt == nil)
            let headings = try #require(task.actions.first { $0.title == "スライドの見出しを3つ書く" })
            let content = try #require(task.actions.first { $0.title == "各ページに要点を書き込む" })
            let tomorrow = try #require(LifeBlockSchedule.planWindow(now: now)?.upperBound)
            // 残り時間や休息の判定に左右されず、今夜に見出し、明日に本文を割り当てる。
            let tonight = SpreadDayDTO(date: Timestamp.planDay(now), steps: [
                SpreadStepDTO(actionId: headings.id, minutes: 25, continued: false)
            ])
            let next = SpreadDayDTO(date: Timestamp.planDay(tomorrow), steps: [
                SpreadStepDTO(actionId: content.id, minutes: 50, continued: false)
            ])
            store.plan?.spread = [SpreadDTO(taskId: task.id, dueAt: task.dueAt, days: [tonight, next], horizonComplete: true)]
            #expect(store.tomorrowStep(after: now, notes: [:])?.1.id == headings.id)

            var wait = ProgressNote(task: task.id, node: headings)
            wait.waiting = "返事待ち"
            #expect(store.tomorrowStep(after: now, notes: [headings.id: wait])?.1.id == content.id)
            var alsoWaiting = ProgressNote(task: task.id, node: content)
            alsoWaiting.waiting = "資料待ち"
            #expect(store.tomorrowStep(after: now, notes: [headings.id: wait, content.id: alsoWaiting]) == nil)
        }
    }

    @Test func tomorrowAgreementWithoutDeadlineOrSpread() throws {
        let (store, row, now) = try fixture()
        #expect(row.dueAt == nil)
        #expect(store.tomorrowStep(after: now, notes: [:])?.1.id == node.id)
        var wait = ProgressNote(task: task, node: node)
        wait.waiting = "返事待ち"
        #expect(store.tomorrowStep(after: now, notes: [node.id: wait]) == nil)
    }

    @Test func externalProgressAndApprovedCallAreDated() throws {
        try ProgressDestination.$enabled.withValue(true) {
            let (store, _, now) = try fixture()
            store.recordCheckpoint(task: task, action: node.id, percent: 50, at: now)
            let notes = try store.database.progressNotes()
            #expect(node.reported(on: Timestamp.planDay(now), in: task, note: notes[node.id]))
            let checkpoint = CallActionProgressDTO(actionId: node.id, actionTitle: node.title, previous: 50, percent: 75)
            let row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "plan", title: "作業",
                                  detail: .init(taskId: task, actionProgress: checkpoint))
            let item = try #require(ReviewItem(row))
            store.recordCallProgress([item], accepting: [row.id])
            var changed = node
            changed.progressPercent = 75
            let saved = try store.database.progressNotes()
            #expect(changed.reported(on: Timestamp.planDay(now), in: task, note: saved[node.id]))
            #expect(!changed.reported(on: Timestamp.planDay(now.addingTimeInterval(86400)), in: task, note: saved[node.id]))
        }
    }

    @Test func reminderStartOnlyDuringDayAndWaitingMutesThisStep() throws {
        let (store, row, now) = try fixture()
        let reminder = FocusReminders.Start(taskID: task, nodeID: node.id)
        let screen = ProgressDestination(owner: owner, reminder: reminder)
        store.progressDestination = screen
        #expect(store.progressStart(screen, at: now)?.nodeID == node.id)
        #expect(store.progressStart(screen, at: now.addingTimeInterval(14 * 3600)) == nil)
        var note = ProgressNote(task: task, node: node)
        note.waiting = "返事待ち"
        try store.database.recordProgress(note)
        ProgressDestination.$enabled.withValue(true) {
            #expect(store.progressStart(screen, at: now) == nil)
            let rows = store.reminderRows([row], at: now)
            #expect(FocusReminders.reminders(plan: nil, tasks: rows, now: now).isEmpty)
        }
        note.waiting = nil
        try store.database.recordProgress(note)
        #expect(store.progressStart(screen, at: now)?.nodeID == node.id)
        let evening = ProgressDestination(owner: owner, reminder: nil)
        store.progressDestination = evening
        #expect(store.progressStart(evening, at: now) == nil)
    }

    @Test func correctionSurvivesReplayButExpiresWithNewProgress() throws {
        try ProgressDestination.$enabled.withValue(true) {
            let (store, _, now) = try fixture()
            var step = node
            step.minutes = 80
            step.progressPercent = 25
            var note = ProgressNote(task: task, node: step)
            note.remaining = 40
            note.waiting = "返事待ち"
            try store.database.recordProgress(note)
            store.recordCheckpoint(task: task, action: step.id, percent: 25, at: now)
            let replayed = try store.database.progressNotes()[step.id]
            #expect(step.remainingEstimate(replayed, in: task) == 40)
            step.progressPercent = 75
            store.recordCheckpoint(task: task, action: step.id, percent: 75, at: now)
            let advanced = try #require(try store.database.progressNotes()[step.id])
            #expect(advanced.remaining == nil)
            #expect(advanced.waiting == "返事待ち")
            #expect(step.remainingEstimate(advanced, in: task) == 20)
        }
    }

    @Test func disablingProgressRestoresRemindersWithoutDeletingWaitingNote() throws {
        let (store, row, now) = try fixture()
        let start = FocusReminders.Start(taskID: task, nodeID: node.id)
        var note = ProgressNote(task: task, node: node)
        note.waiting = "返事待ち"
        try store.database.recordProgress(note)
        ProgressDestination.$enabled.withValue(true) {
            #expect(!store.maySuggest(start, at: now))
        }
        ProgressDestination.$enabled.withValue(false) {
            #expect(store.maySuggest(start, at: now))
            let rows = store.reminderRows([row], at: now)
            #expect(FocusReminders.reminders(plan: nil, tasks: rows, now: now).map(\.taskID) == [task])
        }
        #expect(try store.database.progressNotes()[node.id]?.waiting == "返事待ち")
    }

    @Test func offlineReadKeepsTimestampAndFailedEditForOwnerOnly() async throws {
        let (store, _, now) = try fixture()
        let screen = ProgressDestination(owner: owner, reminder: .init(taskID: task, nodeID: node.id))
        store.progressDestination = screen
        await #expect(throws: URLError.self) { try await store.fetchProgress(screen) }
        #expect(store.cachedProgressTime(screen) == now)
        #expect(store.task(task)?.pendingAction(node.id) == node)
        let edit = PendingProgressEdit(owner: owner, task: task, node: node, patch: .init(done: true), at: now)
        try store.database.retainEdit(edit)
        await #expect(throws: URLError.self) { try await store.sendProgress(edit, destination: screen, retry: false) }
        let saved = try #require(try store.database.pendingEdits(for: owner).first)
        #expect(saved.operation == edit.operation)
        var changed = node
        changed.progressPercent = 75
        #expect(!saved.canRetry(changed))
        store.profile?.userId = UUID()
        #expect(store.cachedProgressTime(screen) == nil)
        #expect(try store.database.pendingEdits(for: UUID()).isEmpty)
        try store.database.eraseAll()
        #expect(try store.database.pendingEdits(for: owner).isEmpty)
    }
}
