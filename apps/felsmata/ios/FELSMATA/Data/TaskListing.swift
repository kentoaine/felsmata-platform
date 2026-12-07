import Foundation

enum TaskState: CaseIterable {
    case notStarted, inProgress, done
}

extension TaskItem {
    var state: TaskState {
        if isDone { return .done }
        let completed = doneCount
        return completed > 0 && completed < subs.count ? .inProgress : .notStarted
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
    }

    let sections: [Section]
    private let counts: [TaskState: Int]

    init(tasks: [TaskItem], category: String?, state: TaskState?, now: Date, calendar: Calendar = .current) {
        let matching = tasks.filter { category == nil || $0.category == category }
        let byState = Dictionary(grouping: matching, by: \.state)
        counts = byState.mapValues(\.count)

        let endOfToday = calendar.dateInterval(of: .day, for: now)?.end ?? now
        var groups: [Kind: [TaskItem]] = [:]
        for progress in [TaskState.inProgress, .notStarted, .done] where state == nil || progress == state {
            let ordered = byState[progress, default: []].sorted { left, right in
                guard let leftDate = left.dueAt else { return false }
                guard let rightDate = right.dueAt else { return true }
                return leftDate < rightDate
            }
            for task in ordered {
                let kind: Kind
                if progress == .done {
                    kind = .done
                } else {
                    let dueByToday = task.dueAt.map { $0 < endOfToday } ?? false
                    kind = task.isPlannedToday || dueByToday ? .today : .soon
                }
                groups[kind, default: []].append(task)
            }
        }
        sections = Kind.allCases.compactMap { kind in
            groups[kind].map { Section(kind: kind, tasks: $0) }
        }
    }

    func count(for state: TaskState) -> Int {
        counts[state, default: 0]
    }
}
