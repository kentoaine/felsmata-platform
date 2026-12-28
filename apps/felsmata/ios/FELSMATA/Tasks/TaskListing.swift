import Foundation

enum TaskState: CaseIterable {
    case notStarted, inProgress, done
}

extension TaskItem {
    var state: TaskState {
        if statusIsDone { return .done }
        let count = progress
        if count.total > 0 && count.done == count.total { return .done }
        return count.done > 0 || actions.contains(where: \.inProgress) ? .inProgress : .notStarted
    }

    func actionsToReopen(retained: TaskListing.CardPosition?) -> Set<UUID>? {
        guard isDone else { return nil }
        if let retained, retained.taskID == id { return retained.unfinished }
        return Set(actions.suffix(1).map(\.id))
    }
}

struct TaskListFilter {
    var state: TaskState? {
        didSet {
            if state == .done { showsCompleted = true }
        }
    }
    var showsCompleted = false

    func showsCards(in section: TaskListing.Kind) -> Bool {
        section != .done || showsCompleted
    }
}

struct TaskListing {
    enum Kind: CaseIterable {
        case today, soon, done
    }

    struct Section: Identifiable {
        let kind: Kind
        let tasks: [TaskItem]
        var id: Kind { kind }

        func position(of task: TaskItem) -> CardPosition? {
            guard kind != .done, !task.isDone, let index = tasks.firstIndex(where: { $0.id == task.id }) else { return nil }
            return CardPosition(taskID: task.id, kind: kind, index: index, state: task.state,
                                unfinished: Set(task.actions.filter { !$0.done }.map(\.id)))
        }
    }

    struct CardPosition: Equatable {
        let taskID: UUID
        let kind: Kind
        let index: Int
        let state: TaskState
        let unfinished: Set<UUID>
    }

    let sections: [Section]
    let displayedCompletion: CardPosition?
    private let counts: [TaskState: Int]
    private let completedPageIsFull: Bool
    private let hasCategoryFilter: Bool

    init(tasks: [TaskItem], category: String?, state: TaskState?, now: Date, calendar: Calendar = .current,
         completedPageIsFull: Bool = false, retained: CardPosition? = nil, plan: DayPlanDTO? = nil) {
        self.completedPageIsFull = completedPageIsFull
        hasCategoryFilter = category != nil
        let matching = tasks.filter { category == nil || $0.category == category }
        let byState = Dictionary(grouping: matching, by: \.state)
        counts = byState.mapValues(\.count)

        let endOfToday = calendar.dateInterval(of: .day, for: now)?.end ?? now
        let current = plan?.date == Timestamp.planDay(now) ? plan : nil
        var startToday: [TaskItem] = []
        var groups: [Kind: [TaskItem]] = [:]
        for progress in [TaskState.inProgress, .notStarted] where state == nil || progress == state {
            let ordered = byState[progress, default: []].sorted { left, right in
                guard let leftDate = left.dueAt else { return false }
                guard let rightDate = right.dueAt else { return true }
                return leftDate < rightDate
            }
            for task in ordered {
                if current?.startDay(for: task)?.state == .today {
                    startToday.append(task)
                    continue
                }
                let dueByToday = task.dueAt.map { $0 < endOfToday } ?? false
                let kind: Kind = task.isPlannedToday || dueByToday ? .today : .soon
                groups[kind, default: []].append(task)
            }
        }
        if !startToday.isEmpty { groups[.today, default: []].insert(contentsOf: startToday, at: 0) }
        var completed = byState[.done, default: []]
        if let retained, state == nil || state == retained.state,
           let index = completed.firstIndex(where: { $0.id == retained.taskID }) {
            let card = completed.remove(at: index)
            let position = min(retained.index, groups[retained.kind, default: []].count)
            groups[retained.kind, default: []].insert(card, at: position)
            displayedCompletion = retained
        } else {
            displayedCompletion = nil
        }
        if state == nil || state == .done, !completed.isEmpty {
            groups[.done] = completed.sorted(using: KeyPathComparator(\.completedAt, order: .reverse))
        }
        sections = Kind.allCases.compactMap { kind in
            groups[kind].map { Section(kind: kind, tasks: $0) }
        }
    }

    func count(for state: TaskState) -> Int {
        counts[state, default: 0]
    }

    func countText(for state: TaskState) -> String {
        countLabel(for: state).text
    }

    func countDescription(for state: TaskState) -> String {
        countLabel(for: state).description
    }

    private func countLabel(for state: TaskState) -> (text: String, description: String) {
        let count = count(for: state)
        guard state == .done, completedPageIsFull else { return ("\(count)", "\(count)件") }
        if hasCategoryFilter && count < TasksResponse.completedLimit {
            return ("\(count)", "読み込み済み\(count)件")
        }
        return ("\(count)+", "\(count)件以上")
    }
}
