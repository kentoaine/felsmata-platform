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

    /// 合意した開始の時刻から、サーバーが声をかけるまでの長さ。
    static let promptDelay: TimeInterval = 5 * 60

    let actionId: UUID
    var reason: Reason?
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
        await withdraw(agreedStarts(at: now).filter { $0.target.taskID == taskID }.map(\.target))
    }

    /// 休憩に入ったとき。休憩が終わるまでに声かけが来る開始だけを止め、休憩のあとの開始は残す。
    /// 集中のあいだに来た声かけは、集中が終わるまで待っているので、集中の始まりから数える。
    func withdrawAgreedStarts(restingUntil end: Date?, at now: Date) async -> String? {
        guard let end else { return nil }
        let since = focusTracker.session?.startedAt ?? now
        return await withdraw(agreedStarts(at: now).filter { start in
            let prompt = start.at.addingTimeInterval(NotStarted.promptDelay)
            return prompt >= since && prompt <= end && start.target != focus
        }.map(\.target))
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

    private func withdraw(_ targets: [FocusTarget]) async -> String? {
        var failure: String?
        for target in targets { failure = await sendDecline(target, unknownIsFine: true) ?? failure }
        return failure
    }

    /// 送れなかったときに、本人へ見せる文を返す。サーバーが知らない開始には、声かけも来ない。
    private func sendDecline(_ target: FocusTarget, unknownIsFine: Bool) async -> String? {
        for attempt in 1...2 {
            guard !schedulingStopped, !Task.isCancelled else { return nil }
            do {
                _ = try await notStarted(target.nodeID, reason: nil)
                return nil
            } catch APIClient.Failure.offline where attempt == 1 {
                continue
            } catch APIClient.Failure.server(404, _) where unknownIsFine {
                return nil
            } catch {
                return schedulingStopped ? nil : "見送りを送れませんでした。\(sharesCallPlan ? "電話" : "通知")が届くことがあります。"
            }
        }
        return nil
    }

    private func notStarted(_ actionID: UUID, reason: NotStarted.Reason?) async throws -> NotStarted.Response {
        try await api.send("POST", "/v1/calls/not-started", NotStarted(actionId: actionID, reason: reason), timeout: 5)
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
            let next = sharesCallPlan ? try await notStarted(prompt.target.nodeID, reason: reason).next : reason.next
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
