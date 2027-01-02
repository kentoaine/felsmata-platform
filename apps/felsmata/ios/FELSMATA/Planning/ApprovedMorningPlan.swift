import Foundation

/// 操作の再送に必要な識別子だけを保存する。日程の入力や予定名は含めない。
struct MorningWithdrawal: Codable {
    let owner: UUID
    let date: String
    let operationId: UUID
    let expected: MorningProposal.Version
    let actionId: UUID?
    let taskId: UUID?
    let slotId: String?

    var request: MorningProposal.Request {
        .init(operationId: operationId, expected: expected, date: date, actionId: actionId)
    }
}

extension Store {
    /// 自動計画は再計算用に残し、ホームと端末通知には同じ確定枠を渡す。
    func displayedPlan(at now: Date) -> DayPlanDTO? {
        guard var day = plan, day.date == Timestamp.planDay(now),
              let owner = profile?.userId ?? database.owner,
              database.owner == nil || database.owner == owner else { return plan }
        let state = MorningMute.read(owner, at: now)
        let approved = morningTimeline.enabledForStore ? state.approved ?? [] : []
        guard !approved.isEmpty || !state.actions.isEmpty || !state.tasks.isEmpty else { return day }
        let replaced = Set(approved.map(\.actionId)).union(state.actions)
        let blocks = approved.compactMap { work -> PlanBlock? in
            guard !state.contains(work.taskId, work.actionId), work.until > work.from,
                  let task = task(work.taskId), !task.isDone, let action = task.pendingAction(work.actionId) else { return nil }
            return PlanBlock(kind: "focus", start: work.start, end: work.end,
                             taskId: work.taskId, stepId: action.id, title: action.title)
        }
        day.blocks.removeAll { block in
            if block.kind == "break" { return blocks.contains { $0.start < block.end && $0.end > block.start } }
            guard block.kind == "focus", let id = block.taskId else { return false }
            return state.tasks.contains(id) || block.stepId.map(replaced.contains) == true
        }
        day.blocks = (day.blocks + blocks).sorted { $0.start < $1.start }
        if var decision = day.decision {
            let prior = decision.blocks
            decision.blocks.removeAll { replaced.contains($0.actionId) || state.tasks.contains($0.taskId) }
            for block in blocks where block.endDate > now {
                guard let id = block.stepId, let task = block.taskId else { continue }
                var piece = prior.first { $0.actionId == id } ?? DayDecision.Piece(
                    actionId: id, taskId: task, title: block.title, start: block.start, end: block.end)
                piece.start = block.start
                piece.end = block.end
                piece.agreed = true
                decision.blocks.append(piece)
            }
            decision.blocks.sort { $0.start < $1.start }
            switch decision.next {
            case .start, .wait: decision.next = nil
            default: break
            }
            day.decision = decision
        }
        return day
    }
}
