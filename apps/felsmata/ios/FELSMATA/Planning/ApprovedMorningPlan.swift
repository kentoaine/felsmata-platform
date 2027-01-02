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

struct MorningDisplay {
    var plan: DayPlanDTO?
    var missed = false
    var overlap = false
    var withdrawing = false
    var changedDraft = false
}

extension Store {
    func displayedPlan(at now: Date) -> DayPlanDTO? { morningDisplay(at: now).plan }

    /// ホームで重なった枠を保留しても、別に約束した着手の電話には元の時刻を使う。
    func startCallPlan(at now: Date) -> DayPlanDTO? {
        guard var day = currentPlan(at: now) else { return nil }
        guard morningTimeline.enabledForStore, let owner = profile?.userId,
              database.owner == nil || database.owner == owner, var decision = day.decision else { return day }
        let state = MorningMute.read(owner, at: now)
        guard state.approved?.isEmpty == false else { return day }
        let agreements = (plan?.decision?.blocks ?? []).filter {
            $0.agreed && !state.contains($0.taskId, $0.actionId)
        }
        let ids = Set(agreements.map(\.actionId))
        guard !ids.isEmpty else { return day }
        decision.blocks.removeAll { ids.contains($0.actionId) }
        decision.blocks.append(contentsOf: agreements)
        decision.blocks.sort { $0.start < $1.start }
        day.decision = decision
        return day
    }

    /// 自動計画は再計算用に残し、ホームと端末通知には同じ確定枠を渡す。
    func morningDisplay(at now: Date) -> MorningDisplay {
        var display = MorningDisplay(plan: plan)
        guard let owner = profile?.userId ?? database.owner,
              database.owner == nil || database.owner == owner else { return display }
        let state = MorningMute.read(owner, at: now)
        display.withdrawing = state.withdrawal?.owner == owner
        display.changedDraft = state.changedDraft == true
        guard var day = plan, day.date == Timestamp.planDay(now) else { return display }
        let approved = morningTimeline.enabledForStore ? state.approved ?? [] : []
        guard !approved.isEmpty || !state.actions.isEmpty || !state.tasks.isEmpty else { return display }
        let replaced = Set(approved.map(\.actionId)).union(state.actions)
        let excluded = replies.exclusions(for: tasks, at: now)
        let slots = approved.compactMap { work -> (block: PlanBlock, fixed: Bool)? in
            guard !state.contains(work.taskId, work.actionId), work.until > work.from,
                  !excluded.contains(where: { $0.actionId == work.actionId && work.from < $0.until }),
                  let task = task(work.taskId), !task.isDone, let action = task.pendingAction(work.actionId) else { return nil }
            let block = PlanBlock(kind: "focus", start: work.start, end: work.end,
                                  taskId: work.taskId, stepId: action.id, title: action.title)
            return (block, work.fixed)
        }
        let blocks = slots.map { $0.block }
        // 分割した工程は最後の確定枠が終わるまで、未完了の案内を出さない。
        let upcoming = Set(blocks.filter { $0.endDate > now }.compactMap(\.stepId))
        display.missed = blocks.contains { block in
            guard let action = block.stepId else { return false }
            return block.endDate <= now && !upcoming.contains(action) && focus?.nodeID != action
        }
        func overlaps(_ start: Double, _ end: Double) -> Bool {
            blocks.contains { $0.start < end && start < $0.end }
        }
        day.blocks.removeAll { block in
            if block.kind == "break" { return overlaps(block.start, block.end) }
            guard block.kind == "focus" else { return false }
            if block.taskId.map(state.tasks.contains) == true || block.stepId.map(replaced.contains) == true { return true }
            guard overlaps(block.start, block.end) else { return false }
            if block.endDate > now { display.overlap = true }
            return true
        }
        day.blocks = (day.blocks + blocks).sorted { $0.start < $1.start }
        if var decision = day.decision {
            let prior = decision.blocks
            decision.blocks.removeAll {
                replaced.contains($0.actionId) || state.tasks.contains($0.taskId) || overlaps($0.start, $0.end)
            }
            for (block, fixed) in slots where block.endDate > now {
                guard let id = block.stepId, let task = block.taskId else { continue }
                var piece = prior.first { $0.actionId == id } ?? DayDecision.Piece(
                    actionId: id, taskId: task, title: block.title, start: block.start, end: block.end)
                piece.start = block.start
                piece.end = block.end
                // fixed は個別に約束した開始だけ。通常の枠は確定後も締切と進捗で声をかける。
                piece.agreed = fixed
                decision.blocks.append(piece)
            }
            decision.blocks.sort { $0.start < $1.start }
            switch decision.next {
            case .start, .wait: decision.next = nil
            default: break
            }
            day.decision = decision
        }
        display.plan = day
        return display
    }
}
