import Foundation

extension DayDecision {
    struct Alternative: Codable, Equatable {
        enum Kind: String, Codable {
            case earlier, prep, split, scope, move, place, deadline, team
        }

        let taskId: UUID
        let kind: Kind
        let resolves: Bool
        let shortageAfter: Double
        var minutesToday: Int?
        var dropIds: [UUID]?
        var toPlace: String?
        var extendDays: Int?

        var outcome: String {
            let minutes = Int(exactly: shortageAfter.rounded(.up)) ?? 0
            return resolves ? "間に合う・不足\(minutes)分" : "あと\(minutes)分不足"
        }

        func title(for task: TaskItem) -> String? {
            guard taskId == task.id, !task.isDone, shortageAfter >= 0, Int(exactly: shortageAfter.rounded(.up)) != nil else { return nil }
            switch kind {
            case .earlier:
                guard let minutesToday, minutesToday > 0 else { return nil }
                return "今日あと\(minutesToday)分"
            case .place:
                guard let toPlace, !toPlace.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      let minutesToday, minutesToday > 0 else { return nil }
                let place = PlaceLabel.allCases.first { $0.kind.rawValue == toPlace }?.rawValue ?? toPlace
                return "\(place)で\(minutesToday)分"
            case .scope:
                guard let actions = removable(in: task), let first = actions.first else { return nil }
                return actions.count == 1 ? "「\(first.title)」を外す" : "「\(first.title)」など\(actions.count)件を外す"
            case .deadline:
                guard let extendDays, extendDays > 0 else { return nil }
                return "締切を\(extendDays)日のばす相談"
            case .team: return "チームに分担を相談"
            case .prep: return HomeCopy.remedy(.prep).label
            case .split: return HomeCopy.remedy(.split).label
            case .move: return "急がない1つを後へ"
            }
        }

        func removable(in task: TaskItem) -> [TaskNode]? {
            guard let dropIds, !dropIds.isEmpty, task.id == taskId, !task.isDone,
                  Set(dropIds).count == dropIds.count else { return nil }
            let actions = dropIds.compactMap(task.pendingAction)
            guard actions.count == dropIds.count, actions.allSatisfy({ $0.skippable == true && !$0.inProgress }),
                  task.actions.contains(where: { !$0.done && !dropIds.contains($0.id) }) else { return nil }
            return actions
        }

        var symbol: String {
            switch kind {
            case .earlier: "play.fill"
            case .place: "play.fill"
            case .scope: "minus.circle"
            case .deadline: "calendar.badge.clock"
            case .team: "person.2"
            case .prep: HomeCopy.remedy(.prep).symbol
            case .split: HomeCopy.remedy(.split).symbol
            case .move: HomeCopy.remedy(.move).symbol
            }
        }

        func consultation(title: String) -> String? {
            switch kind {
            case .team: return "「\(title)」を分担できるか、相談させてください。"
            case .deadline:
                guard let extendDays, extendDays > 0 else { return nil }
                return "「\(title)」の締切を\(extendDays)日延ばせるか、相談させてください。"
            default: return nil
            }
        }
    }

    func choices(for task: TaskItem) -> [Alternative] {
        Array(alternatives.lazy.filter { $0.title(for: task) != nil }.prefix(3))
    }
}

extension Store {
    func startAlternative(_ choice: DayDecision.Alternative) {
        guard choice.kind == .earlier || choice.kind == .place, let minutes = choice.minutesToday,
              let task = task(choice.taskId), let step = nextStep(for: task), isCurrent(choice, for: task) else { return }
        startFocus(on: task.id, nodeID: step.id, chosenMinutes: minutes)
    }

    func moveAlternative(_ choice: DayDecision.Alternative) async {
        guard choice.kind == .move, let task = task(choice.taskId), isCurrent(choice, for: task),
              let outlook = shortage(for: task.id) else { return }
        let tomorrow = LifeBlockSchedule.planWindow(now: sources.now())?.upperBound ?? outlook.dueDate
        let candidate = plan?.decision?.blocks.first { piece in
            guard piece.taskId != task.id, piece.startDate >= sources.now(), piece.startDate < outlook.dueDate,
                  !piece.reasons.contains(where: { $0.kind == .mustToday || $0.kind == .dueSoon }),
                  let other = self.task(piece.taskId), other.pendingAction(piece.actionId) != nil else { return false }
            return other.dueAt.map { $0 > max(tomorrow, outlook.dueDate) } ?? true
        }
        guard let candidate else { tab = .tasks; return }
        await setAsideOthers(for: outlook, actionID: candidate.actionId)
    }

    func removeOptionalActions(_ choice: DayDecision.Alternative, confirmed actions: [TaskNode]) async throws {
        guard choice.kind == .scope, let task = task(choice.taskId), isCurrent(choice, for: task),
              choice.removable(in: task) == actions else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
        for action in actions {
            guard let current = self.task(task.id), current.pendingAction(action.id) == action,
                  focus?.nodeID != action.id else { throw APIClient.Failure.server(status: 409, code: "task_changed") }
            try await editTree(.delete(action.id), in: task.id)
        }
    }

    private func isCurrent(_ choice: DayDecision.Alternative, for task: TaskItem) -> Bool {
        shortage(for: task.id) != nil && currentPlan(at: sources.now())?.decision?.choices(for: task).contains(choice) == true
    }
}
