import Foundation

struct NotStarted: Encodable, Equatable {
    enum Reason: String, Codable, CaseIterable {
        case tooBig = "too_big"
        case wrongPlace = "wrong_place"
        case unclear
        case lowCapacity = "low_capacity"
        case interrupted

        var label: String {
            switch self {
            case .tooBig: "大きすぎた"
            case .wrongPlace: "場所が合わない"
            case .unclear: "何をするか曖昧"
            case .lowCapacity: "余力が無い"
            case .interrupted: "割り込み"
            }
        }

        var next: Response.Next {
            switch self {
            case .tooBig: .split
            case .wrongPlace: .suggestPlace
            case .unclear: .rephrase
            case .lowCapacity: .redistribute
            case .interrupted: .keep
            }
        }
    }

    struct Response: Decodable {
        enum Next: String {
            case split, rephrase, redistribute, keep
            case suggestPlace = "suggest_place"
        }
        private enum CodingKeys: String, CodingKey { case next }
        let next: Next

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            let value = try fields.decodeIfPresent(String.self, forKey: .next)
            next = value.flatMap(Next.init(rawValue:)) ?? .keep
        }
    }

    /// 合意した開始の時刻から、サーバーが声をかけるまでの長さ。ふつうは短い方、控えめは長い方。
    static let promptDelay: ClosedRange<TimeInterval> = 15 * 60 ... 20 * 60

    let actionId: UUID
    var reason: Reason?
    /// この時刻を過ぎたら、もう一度だけ声をかけてよい。無ければ、その日は声をかけない。
    var until: Date?
}

struct StartPrompt: Equatable {
    enum Step: Equatable {
        case ask, sending, revise, rename, place, redistribute, failed
    }

    let target: FocusTarget
    var step = Step.ask
    var afterDecline = false
}

extension Store {
    func respondToReminder(_ intent: FocusReminders.Intent) async {
        guard !schedulingStopped, !needsOnboarding else { return }
        switch intent {
        case .start(let start):
            startFocus(from: start)
        case .call(let start):
            let target = focusTarget(from: start)
            startCall(.nudge, about: CallInvitation(startingAction: target?.nodeID, of: target?.taskID))
        case .decline(let start):
            guard let target = focusTarget(from: start), focus != target else { return }
            tab = .home
            await declineNow(target, minutes: focusLength(of: target, offered: start.minutes).minutes)
        }
    }

    /// 電話が切でも、合意した開始の時刻にはサーバーが声をかける。見送ったことを伝えて止める。
    func reportDecline(_ target: FocusTarget, at now: Date) async {
        let agreed = task(target.taskID)?.plannedAt.map { Timestamp.planDay($0) == Timestamp.planDay(now) } == true
        guard sharesCallPlan || agreed, let failure = await sendDecline(target, unknownIsFine: !sharesCallPlan) else { return }
        replies.note = failure
    }

    /// 「今日はここまで」のとき。その作業の、今日の合意した開始への声かけを止める。
    func withdrawAgreedStart(of taskID: UUID, at now: Date) async -> String? {
        guard let target = agreedStarts(at: now).first(where: { $0.target.taskID == taskID })?.target else { return nil }
        replies.setWithdrawnStart(target.nodeID, of: taskID, at: now)
        return await inOrder { [self] in await sendDecline(target, unknownIsFine: true) }
    }

    /// 「今日の候補に戻す」のとき。「今日はここまで」で止めた声かけを戻す。
    func restoreAgreedStart(of taskID: UUID, at now: Date) async -> String? {
        guard let action = replies.withdrawnStart(of: taskID, at: now) else { return nil }
        return await inOrder { [self] in
            await deliver("元に戻したことを送れませんでした。\(sharesCallPlan ? "電話" : "通知")が届かないことがあります。", unknownIsFine: true) {
                try await api.delete("/v1/calls/not-started/\(action.uuidString)", timeout: 5)
            }
        }
    }

    /// 「今日はここまで」と取り消しを、押した順に届ける。
    private func inOrder(_ send: @escaping @MainActor () async -> String?) async -> String? {
        let previous = replies.withdrawing
        let sending = Task {
            _ = await previous?.value
            return await send()
        }
        replies.withdrawing = sending
        return await sending.value
    }

    /// 休憩に入ったとき。休憩が終わるまでに声かけが来る開始だけを、休憩の終わりまで待たせる。
    /// 集中のあいだに来た声かけは、集中が終わるまで待っているので、集中の始まりから数える。
    func withdrawAgreedStarts(restingUntil end: Date?, at now: Date) async -> String? {
        guard let end else { return nil }
        let since = focusTracker.session?.startedAt ?? now
        let delay = NotStarted.promptDelay
        var failure: String?
        for start in agreedStarts(at: now) where start.target != focus
            && start.at.addingTimeInterval(delay.upperBound) >= since && start.at.addingTimeInterval(delay.lowerBound) <= end {
            failure = await sendDecline(start.target, until: end, unknownIsFine: true) ?? failure
        }
        return failure
    }

    /// 本人が合意した今日の開始。計画に置いた行動が無ければ、その作業の次の行動とみる。
    private func agreedStarts(at now: Date) -> [(target: FocusTarget, at: Date)] {
        let blocks = currentPlan(at: now)?.decision?.blocks ?? []
        return tasks.compactMap { task in
            guard !task.isDone, let start = task.plannedAt, Timestamp.planDay(start) == Timestamp.planDay(now),
                  let action = blocks.first(where: { $0.taskId == task.id && $0.agreed })?.actionId
                    ?? task.actions.first(where: { !$0.done })?.id else { return nil }
            return (FocusTarget(taskID: task.id, nodeID: action), start)
        }
    }

    private func sendDecline(_ target: FocusTarget, until: Date? = nil, unknownIsFine: Bool) async -> String? {
        await deliver("見送りを送れませんでした。\(sharesCallPlan ? "電話" : "通知")が届くことがあります。", unknownIsFine: unknownIsFine) {
            _ = try await notStarted(.init(actionId: target.nodeID, until: until))
        }
    }

    /// 送れなかったときに、本人へ見せる文を返す。サーバーが知らない開始には、声かけも来ない。
    private func deliver(_ failure: String, unknownIsFine: Bool, _ send: () async throws -> Void) async -> String? {
        for attempt in 1...2 {
            guard !schedulingStopped, !Task.isCancelled else { return nil }
            do {
                try await send()
                return nil
            } catch APIClient.Failure.offline where attempt == 1 {
                continue
            } catch APIClient.Failure.server(404, _) where unknownIsFine {
                return nil
            } catch {
                return schedulingStopped ? nil : failure
            }
        }
        return nil
    }

    private func notStarted(_ input: NotStarted) async throws -> NotStarted.Response {
        try await api.send("POST", "/v1/calls/not-started", input, timeout: 5)
    }

    private func canAskAboutStart(_ target: FocusTarget, afterDecline: Bool) -> Bool {
        !schedulingStopped && (afterDecline || sharesCallPlan) && focus == nil && task(target.taskID)?.pendingAction(target.nodeID) != nil
            && !mutedTasks(at: sources.now()).contains(target.taskID)
    }

    func askAboutStart(_ target: FocusTarget, afterDecline: Bool = false) {
        guard canAskAboutStart(target, afterDecline: afterDecline) else { return }
        replies.askAboutStart(target, at: sources.now(), afterDecline: afterDecline)
        if replies.startPrompt?.target == target { tab = .home }
    }

    var startPrompt: StartPrompt? {
        guard let prompt = replies.startPrompt, replies.today.day == Timestamp.planDay(sources.now()),
              canAskAboutStart(prompt.target, afterDecline: prompt.afterDecline) else { return nil }
        return prompt
    }

    func dismissStartPrompt(_ prompt: StartPrompt) {
        guard replies.startPrompt?.target == prompt.target else { return }
        replies.startPrompt = nil
        if replies.awaitingReason?.actionId == prompt.target.nodeID { releaseReaction() }
    }

    func answerStartPrompt(_ prompt: StartPrompt, reason: NotStarted.Reason) async {
        guard startPrompt == prompt, prompt.step == .ask else { return }
        var sending = prompt
        sending.step = .sending
        replies.startPrompt = sending
        if replies.awaitingReason?.actionId == prompt.target.nodeID {
            releaseReaction(Reaction.Reason(rawValue: reason.rawValue))
        }
        do {
            let next = sharesCallPlan ? try await notStarted(.init(actionId: prompt.target.nodeID, reason: reason)).next : reason.next
            guard startPrompt == sending else { return }
            switch next {
            case .split: replies.startPrompt?.step = .revise
            case .rephrase: replies.startPrompt?.step = .rename
            case .suggestPlace: replies.startPrompt?.step = .place
            case .redistribute:
                let updated = await refreshPlan()
                if startPrompt == sending { replies.startPrompt?.step = updated ? .redistribute : .failed }
            case .keep: replies.startPrompt = nil
            }
        } catch {
            if startPrompt == sending { replies.startPrompt?.step = .failed }
        }
    }
}
