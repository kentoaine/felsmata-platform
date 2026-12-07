import Foundation
import Testing
@testable import FELSMATA

struct TaskListingTests {
    private let now = Date(timeIntervalSince1970: 0)
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
        return calendar
    }()
    private let categories = [
        CategoryDTO(id: UUID(), name: "仕事", color: TaskMapping.palette[0], position: 0),
        CategoryDTO(id: UUID(), name: "家事", color: TaskMapping.palette[1], position: 1),
    ]

    private func task(_ title: String = "", category: CategoryDTO? = nil, status: String = "open",
                      steps: [Bool] = [], due: Date? = nil, planned: Bool = false) -> TaskItem {
        let id = UUID()
        let row = TaskDTO(
            id: id, categoryId: category?.id, title: title, goal: "", dueAt: due, load: "normal",
            status: status, source: "manual", createdAt: now, completedAt: nil,
            fmTaskSteps: steps.enumerated().map { index, done in
                StepDTO(id: UUID(), taskId: id, title: "手順", minutes: 25, position: index,
                        doneAt: done ? Timestamp.format(now) : nil)
            }
        )
        return TaskMapping.item(row, categories: categories, plannedToday: planned ? [id] : [])
    }

    private func listing(_ tasks: [TaskItem], category: String? = nil, state: TaskState? = nil) -> TaskListing {
        TaskListing(tasks: tasks, category: category, state: state, now: now, calendar: calendar)
    }

    @Test func stateUsesTaskStatusAndPartialStepCompletion() {
        #expect(task().state == .notStarted)
        #expect(task(steps: [false, false]).state == .notStarted)
        #expect(task(steps: [false, true]).state == .inProgress)
        #expect(task(steps: [true, true]).state == .notStarted)
        #expect(task(status: "done").state == .done)
        #expect(task(status: "done", steps: [true, false]).state == .done)
    }

    @Test func categoryAndStateFilterRowsWhileChipCountsCoverTheWholeCategory() {
        let work = categories[0]
        let home = categories[1]
        let active = task("実行中", category: work, steps: [true, false])
        let doneToday = task("今日の完了", category: work, status: "done", due: now)
        let doneUndated = task("期限なしの完了", category: work, status: "done")
        let tasks = [task(category: work), active, doneUndated, doneToday,
                     task(category: home, steps: [true, false]), task(status: "done")]
        let filtered = listing(tasks, category: work.name, state: .inProgress)

        #expect(filtered.sections.map(\.kind) == [.soon])
        #expect(filtered.sections.flatMap(\.tasks) == [active])
        #expect(filtered.count(for: .notStarted) == 1)
        #expect(filtered.count(for: .inProgress) == 1)
        #expect(filtered.count(for: .done) == 2)

        let completed = listing(tasks, category: work.name, state: .done)
        #expect(completed.sections.map(\.kind) == [.done])
        #expect(completed.sections.flatMap(\.tasks) == [doneToday, doneUndated])
        #expect(listing(tasks).count(for: .done) == 3)
        #expect(listing(tasks, category: home.name, state: .done).sections.isEmpty)
        #expect(listing([]).sections.isEmpty)
    }

    @Test func withinASectionProgressComesFirstThenDeadlineWithUndatedTasksLast() {
        let earlier = now.addingTimeInterval(172_800)
        let later = now.addingTimeInterval(259_200)
        let progressLater = task("執筆", steps: [true, false], due: later)
        let progressEarlier = task("準備", steps: [false, true], due: earlier)
        let firstTied = task("確認", due: earlier)
        let secondTied = task("連絡", due: earlier)
        let undated = task("整理")
        let tasks = [undated, firstTied, progressLater, secondTied, progressEarlier]

        #expect(listing(tasks).sections.flatMap(\.tasks) == [progressEarlier, progressLater, firstTied, secondTied, undated])
    }

    @Test func stateChipsAnnounceTheCountForEachStateInTheSelectedCategory() {
        let work = categories[0]
        let tasks = [task(category: work), task(category: work),
                     task(category: work, steps: [true, false]), task(status: "done")]
        let result = listing(tasks, category: work.name, state: .inProgress)
        let labels = TaskState.allCases.map { $0.accessibilityLabel(count: result.count(for: $0)) }

        #expect(labels == ["未着手、2件", "実行中、1件", "完了、0件"])
    }

    @Test func localMidnightSeparatesTodayAndSoonAndPlannedTasksStayInToday() throws {
        let today = calendar.startOfDay(for: now)
        let tomorrow = try #require(calendar.date(byAdding: .day, value: 1, to: today))
        let overdue = task("前日", due: today.addingTimeInterval(-1))
        let tonight = task("当日", due: tomorrow.addingTimeInterval(-1))
        let midnight = task("翌日", due: tomorrow)
        let planned = task("予定あり", planned: true)
        let undated = task("予定なし")
        let done = task(status: "done", due: today)
        let result = listing([midnight, planned, undated, tonight, done, overdue])

        #expect(result.sections.map(\.kind) == [.today, .soon, .done])
        #expect(result.sections.map(\.tasks) == [[overdue, tonight, planned], [midnight, undated], [done]])
        let nextDay = TaskListing(tasks: [midnight], category: nil, state: nil, now: tomorrow, calendar: calendar)
        #expect(nextDay.sections.map(\.kind) == [.today])
    }
}
