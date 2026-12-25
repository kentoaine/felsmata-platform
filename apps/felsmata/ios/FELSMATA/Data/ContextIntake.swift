import Foundation

/// 文章で渡す入口と、まだ確かめていない候補。文章はサーバーが受け取るまで手放さない。
@MainActor
@Observable
final class ContextIntake {
    enum Source: String, Identifiable {
        case paste, share
        var id: Self { self }
    }

    struct Draft: Equatable {
        enum Phase { case editing, sending, failed, personalData, nothingFound }
        static let limit = 8000

        var text = "" {
            didSet { if text != oldValue { phase = .editing } }
        }
        fileprivate(set) var phase = Phase.editing
        /// 共有の受け箱から読んだ文章なら、その1件。
        fileprivate var entryID: UUID?

        var body: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
        var length: Int { body.utf16.count }
        var canSend: Bool { phase != .sending && phase != .personalData && (1...Self.limit).contains(length) }

        var containsPersonalData: Bool {
            let normalized = body.precomposedStringWithCompatibilityMapping
                .replacingOccurrences(of: #"[\p{Cf}\p{Cc}\s]"#, with: "", options: .regularExpression)
            return [
                #"\S@\S|(?:氏名|本名|姓名|フルネーム|名前|住所|居住地|電話番号|メールアドレス|パスワード|認証コード)[:=はが]\S"#,
                #"丁目|番地|号室|〒\d{3}[-ー]?\d{4}|(?:^|\D)(?:0|\+81)(?:[-ー]?\d){9,10}(?:\D|$)"#,
                #"(?:HRV?|心拍数?|体温|血圧|睡眠(?:時間)?|安静時心拍数?)[:=はが]?\d|\d(?:bpm|mmHg|時間睡眠)"#,
                #"(?:api[_-]?key|password|full[_-]?name|address|phone|氏名|住所)[:=]\S"#,
            ].contains { normalized.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }
        }
    }

    var presented: Source?
    var paste = Draft()
    var share = Draft()
    fileprivate(set) var shared: [SharedInbox.Entry] = []
    fileprivate(set) var pending: [ContextItem] = []
    var introductions: [UUID: AgentIntroduction] = [:]
    fileprivate(set) var replying: UUID?
    fileprivate(set) var failedReply: UUID?
    var firstReview: [UUID]?
    @ObservationIgnored fileprivate var revision = 0

    subscript(source: Source) -> Draft {
        get { source == .paste ? paste : share }
        set { if source == .paste { paste = newValue } else { share = newValue } }
    }

    fileprivate func add(_ items: [ContextItem]) {
        let known = Set(pending.map(\.id))
        pending += items.filter { !known.contains($0.id) }
        revision += 1
    }

    fileprivate func remove(_ id: UUID) {
        pending.removeAll { $0.id == id }
        revision += 1
    }

    /// 受け箱の次の1件を下書きに移す。直しかけの同じ1件はそのまま使う。
    fileprivate func loadNextShared() -> Bool {
        guard let entry = shared.first else { return false }
        if share.entryID != entry.id { share = Draft(text: entry.text, entryID: entry.id) }
        return true
    }
}

// MARK: - 文章を渡す

extension Store {
    /// 下書きを送り、Inbox と確認待ちに分けて受け取る。共有は受け箱が空になるまで1件ずつ送る。
    func submitIntake(_ source: ContextIntake.Source, now: Date = .now) async {
        var found = 0
        repeat {
            guard let count = await ingest(source, now: now) else { return }
            found += count
            if let id = intake[source].entryID { removeShared(id) }
        } while source == .share && intake.loadNextShared()

        guard found > 0 else {
            intake[source].phase = .nothingFound
            return
        }
        intake[source] = ContextIntake.Draft()
        if intake.presented == source {
            intake.presented = nil
            if !needsOnboarding { openConfirmations() }
        }
        await refreshPlan()
    }

    func submitShared(now: Date = .now) async {
        guard intake.loadNextShared() else { return }
        intake.presented = .share
        await submitIntake(.share, now: now)
    }

    /// 受け取った件数。送れなかったときは文章を残して nil。
    private func ingest(_ source: ContextIntake.Source, now: Date) async -> Int? {
        let draft = intake[source]
        guard let owner = profile?.userId, profile?.allowsAdditionalAI == true, draft.canSend else { return nil }
        guard !draft.containsPersonalData else {
            intake[source].phase = .personalData
            return nil
        }
        intake[source].phase = .sending
        do {
            let input = IngestionInput(text: draft.body, source: source.rawValue, now: now)
            let response: IngestionResponse = try await api.send("POST", "/v1/ingestions", input, timeout: 60)
            guard !schedulingStopped, profile?.userId == owner, profile?.allowsAdditionalAI == true else {
                intake[source].phase = .failed
                return nil
            }
            let items = response.context.compactMap(ContextItem.init)
            mergeTasks(response.tasks)
            intake.add(items)
            if source == .paste, needsOnboarding, !response.tasks.isEmpty || !items.isEmpty {
                let tasks = response.tasks.filter { $0.status == "inbox" }.map(\.id)
                let context = items.filter { !$0.needsTime }.map(\.id)
                intake.firstReview = Array((tasks + context).prefix(5))
            }
            return response.tasks.count + items.count
        } catch APIClient.Failure.server(422, "personal_data") {
            intake[source].phase = .personalData
            return nil
        } catch {
            if case APIClient.Failure.server(403, _) = error, let me: MeResponse = try? await api.get("/v1/me") {
                profile = me.profile
            }
            intake[source].phase = .failed
            return nil
        }
    }

    func readSharedInbox() {
        intake.shared = sources.sharedInbox?.entries() ?? []
    }

    func discardShared() {
        for entry in intake.shared { removeShared(entry.id) }
        intake.share = ContextIntake.Draft()
    }

    /// 端末の記録を消すときとログアウトのときに、渡しかけの文章も残さない。
    func eraseIntake() throws {
        IntroductionReceipts(owner: database.owner)?.clear()
        intake.introductions.removeAll()
        intake.firstReview = nil
        intake.paste = ContextIntake.Draft()
        intake.share = ContextIntake.Draft()
        intake.shared = []
        try sources.sharedInbox?.removeAll()
    }

    private func removeShared(_ id: UUID) {
        intake.shared.removeAll { $0.id == id }
        do {
            try sources.sharedInbox?.remove(id)
        } catch {
            Self.logger.error("shared_remove_failed")
        }
    }
}

// MARK: - 確かめる

extension Store {
    /// 確認待ちを読み直す。端末に置き終えてサーバーへの返事だけ届いていない物は、聞き直さずに返事を送り直す。
    func refreshContext(introduced: [AgentIntroduction.Item] = [], afterConflict stale: ContextItem? = nil) async {
        let revision = intake.revision
        let owner = profile?.userId
        guard let response: ContextResponse = try? await api.get("/v1/context"), revision == intake.revision,
              !schedulingStopped, owner == profile?.userId else { return }
        if let stale, let accepted = response.accepted?.first(where: { $0.id == stale.id && $0.status == "accepted" }) {
            do {
                _ = try applyReplacement(stale, saved: accepted, time: nil)
            } catch {
                Self.logger.error("context_replacement_failed")
            }
        }
        let items = response.pending.compactMap { row -> ContextItem? in
            guard let linked = introduced.first(where: { $0.pendingContextId == row.id }) else { return ContextItem(row) }
            var candidate = row
            candidate.replacement = row.replacement ?? linked.replacement
            candidate.question = row.question ?? linked.question
            return ContextItem(candidate)
        }
        let placed = Set(lifeBlocks.map(\.id))
        let visible = items.filter { !placed.contains($0.id) || $0.replacement != nil || $0.id == stale?.id }
        let linked = Set(introduced.compactMap(\.pendingContextId))
        intake.pending = visible.filter { linked.contains($0.id) } + visible.filter { !linked.contains($0.id) }
        for item in items where placed.contains(item.id) && item.replacement == nil && item.id != stale?.id && item.id != intake.replying {
            do {
                _ = try await sendReply(to: item, accept: true, time: nil)
            } catch APIClient.Failure.server(409, _) {
                if stale == nil { await refreshContext(afterConflict: item) }
                return
            } catch {
                Self.logger.error("context_reply_pending")
            }
        }
    }

    func reply(to item: ContextItem, accept: Bool, time: LifeBlock? = nil) async {
        guard intake.replying == nil, intake.pending.contains(item), !schedulingStopped else { return }
        intake.replying = item.id
        intake.failedReply = nil
        let owner = profile?.userId
        defer { intake.replying = nil }
        var replanning: Task<Void, Never>?
        do {
            if item.replacement == nil { replanning = try place(item, accept: accept, time: time) }
            let saved = try await sendReply(to: item, accept: accept, time: time)
            guard !schedulingStopped, profile?.userId == owner else { return }
            if let saved { replanning = try applyReplacement(item, saved: saved, time: time) }
        } catch APIClient.Failure.server(409, _) {
            guard !schedulingStopped, profile?.userId == owner else { return }
            await refreshContext(afterConflict: item)
            await refreshPlan()
            return
        } catch {
            intake.failedReply = item.id
            return
        }
        intake.remove(item.id)
        if let replanning { await replanning.value } else if accept { await refreshPlan() }
    }

    private func applyReplacement(_ item: ContextItem, saved: ContextItemDTO, time: LifeBlock?) throws -> Task<Void, Never>? {
        guard let change = item.replacement else { return nil }
        guard saved.id == item.id, saved.status == "accepted", saved.replacement == change else {
            throw APIClient.Failure.server(status: 409, code: "context_changed")
        }
        switch change.target {
        case .memory:
            try memory.remember(changes: [.init(before: change.before, beforeID: change.id)])
            return nil
        case .context:
            guard let block = saved.block(for: item.kind, name: item.statement) ?? time ?? item.block, block.id == item.id else {
                throw LifeSettingsError.invalidSchedule
            }
            return try saveLifeBlock(block, replacing: change.id)
        }
    }

    /// 候補と時間帯は同じ ID なので、何度行っても1つにしかならない。
    private func place(_ item: ContextItem, accept: Bool, time: LifeBlock?) throws -> Task<Void, Never>? {
        let placed = placedBlock(for: item)
        guard accept else { return placed == nil ? nil : try removeLifeBlock(id: item.id) }
        return try (time ?? (placed == nil ? item.block : nil)).flatMap(place)
    }

    private func place(_ block: LifeBlock) throws -> Task<Void, Never>? {
        let placed = lifeBlocks.first { $0.id == block.id }
        guard block != placed else { return nil }
        var events: [BusyInterval] = []
        if case let .once(start, end) = block.schedule { events = sources.events(start, end) }
        return placed == nil && block.isCovered(by: lifeBlocks, events: events) ? nil : try saveLifeBlock(block)
    }

    /// 計画についての質問の答えに付いた時間帯を置く。同じ質問には同じ ID を使うので、答え直しても1つにしかならない。
    func place(_ structured: ContextItemDTO.Structured?, answering question: DayDecision.Question) throws -> Task<Void, Never>? {
        try place(structured, as: question.contextId ?? UUID(derivedFrom: question.id), topic: question.topic)
    }

    /// 画面か通話で受け入れた時間帯を置く。確認待ちに同じ候補があれば、その文を名前にして候補から外す。
    func place(_ structured: ContextItemDTO.Structured?, as id: UUID, topic: DayDecision.Question.Topic?) throws -> Task<Void, Never>? {
        let asked = intake.pending.first { $0.id == id }
        let kind: ContextItem.Kind = structured?.weekdays == nil ? .commitment : .routine
        let replanning = try structured?.schedule(for: kind).flatMap { schedule -> Task<Void, Never>? in
            let block = LifeBlock(id: id, kind: .other,
                                  name: asked?.statement ?? HomeCopy.answeredName(topic),
                                  blocksCalls: structured?.blocksCalls ?? (kind == .commitment), schedule: schedule)
            return block.isValid ? try place(block) : nil
        }
        if let asked { intake.remove(asked.id) }
        return replanning
    }

    func placedBlock(for item: ContextItem) -> LifeBlock? { lifeBlocks.first { $0.id == item.id } }

    private func sendReply(to item: ContextItem, accept: Bool, time: LifeBlock?) async throws -> ContextItemDTO? {
        let answered = accept && item.needsTime ? time ?? placedBlock(for: item) : nil
        let path = "/v1/context/\(item.id.uuidString)/reply"
        let input = ContextReplyInput(accept: accept, structured: answered.map(ContextItemDTO.Structured.init))
        if accept && item.replacement != nil { return try await api.send("POST", path, input) }
        try await api.send("POST", path, input)
        return nil
    }
}
