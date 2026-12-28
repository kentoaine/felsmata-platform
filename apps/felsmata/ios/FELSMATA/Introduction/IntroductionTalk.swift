import Foundation
import Observation

/// いつもの AI との対話を、つなぐところから反映まで進める。Mac で貼るあいだに終了されても、同じところから続ける。
@MainActor @Observable
final class IntroductionTalk {
    enum Stage: Equatable {
        case choosing
        case connecting(AgentKind)
        /// 開き直した直後は、対話の中身をまだ読んでいない。
        case open(IntroductionProgress, Introduction?)
    }

    enum Trouble: Equatable { case refused, expired, crowded, interrupted, unreadable, notKept }

    static let followUpInterval: TimeInterval = 24 * 3600

    private(set) var stage = Stage.choosing
    private(set) var trouble: Trouble?
    /// 押したが、まだサーバーに届いていない答え。
    private(set) var choices: [UUID: Bool] = [:]
    @ObservationIgnored private weak var store: Store?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var queue: [Introduction.Decision] = []
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var changed: Set<Introduction.Question> = []
    /// 自分で始めた対話が、アプリの終了で途切れたか。
    @ObservationIgnored private var interrupted = false

    init(store: Store, defaults: UserDefaults = .standard) {
        self.store = store
        self.defaults = defaults
        do {
            if let progress = try store.database.introductionProgress() {
                stage = .open(progress, nil)
                interrupted = !progress.followUp
            }
        } catch {
            Store.logger.error("introduction_restore_failed")
        }
    }

    var allowed: Bool {
        guard let store, let profile = store.profile, profile.allowsAdditionalAI, !store.schedulingStopped else { return false }
        return store.database.owner == nil || store.database.owner == profile.userId
    }

    /// 反映した基礎情報を、通話の相手にも渡すか。
    var sharesFacts: Bool { store?.profile?.allowsCallSharing == true }

    var connections: [McpConnection] {
        guard allowed, let store else { return [] }
        return store.preparationConnections.filter { $0.canIntroduce == true }
    }

    var introduction: Introduction? {
        guard case .open(_, let introduction) = stage else { return nil }
        return introduction
    }

    /// あとから聞く分を待っているだけなら、別の AI をつなげる。
    var canChoose: Bool {
        guard case .open(let progress, let introduction) = stage else { return stage == .choosing }
        return progress.followUp && introduction?.phase != .talking && introduction?.phase != .review
    }

    /// 閉じても続いている、戻れる対話。
    var isOpen: Bool {
        if case .open = stage { !canChoose } else { false }
    }

    var unanswered: Int { introduction?.pending.count { choices[$0.id] == nil } ?? 0 }
    /// 見送っていない用件の候補。
    var candidates: [Introduction.Item] { introduction?.candidates.filter { choices[$0.id] != false } ?? [] }
    /// 相手が話し終え、本人が選ぶ答えも残っていない。
    var settled: Bool { introduction.map { !$0.awaitsAgent && $0.pending.isEmpty } == true && choices.isEmpty }

    // MARK: - 始める

    func connect(_ entry: AgentKind) async {
        await start(entry) { api in
            let link = try await api.issueLink(for: entry)
            guard link.isValid(for: api.baseURL) else { throw APIClient.Failure.server(status: 502, code: "invalid_link") }
            return (link.connectionId, link)
        }
    }

    func ask(_ connection: McpConnection) async {
        await start(AgentKind(connection: connection)) { _ in (connection.id, nil) }
    }

    /// 使われないまま 15 分を過ぎた鍵を、同じ AI で作り直す。
    func renewLink() async {
        guard case .open(let progress, _) = stage else { return }
        await close()
        await connect(progress.entry)
    }

    /// つながっている AI のうち、まだ答えていないものに聞いておく。利用者は何もしない。
    func askUnheard(now: Date = .now) async {
        guard stage == .choosing, allowed, let store, let owner = store.database.owner else { return }
        let key = "introduction.followUp.\(owner.uuidString)"
        guard now.timeIntervalSince(defaults.object(forKey: key) as? Date ?? .distantPast) >= Self.followUpInterval else { return }
        await store.agentConnections.reload(offerPairingIfEmpty: false)
        let heard = heard
        guard let connection = connections.filter({ !heard.contains($0.id.uuidString) })
            .max(by: { $0.createdAt < $1.createdAt }) else { return }
        defaults.set(now, forKey: key)
        await start(AgentKind(connection: connection), followUp: true) { _ in (connection.id, nil) }
        if stage == .choosing { trouble = nil }
    }

    /// 全部の問いに答えた接続。
    private var heard: [String] {
        guard let owner = store?.database.owner else { return [] }
        return defaults.stringArray(forKey: "introduction.heard.\(owner.uuidString)") ?? []
    }

    private func markHeard(_ connection: UUID) {
        guard let owner = store?.database.owner, !heard.contains(connection.uuidString) else { return }
        defaults.set(heard + [connection.uuidString], forKey: "introduction.heard.\(owner.uuidString)")
    }

    private func start(_ entry: AgentKind, followUp: Bool = false,
                       connection: (APIClient) async throws -> (UUID, AgentLink?)) async {
        guard canChoose, allowed, let store else { return }
        await close()
        stage = .connecting(entry)
        trouble = nil
        do {
            let (id, link) = try await connection(store.api)
            let reply = try await store.api.startIntroduction(.init(connectionId: id, followUp: followUp ? true : nil))
            guard stage == .connecting(entry), allowed else { return }
            let progress = IntroductionProgress(introduction: reply.id, connection: id, entry: entry, link: link, followUp: followUp)
            stage = .open(progress, nil)
            save(progress)
            await receive(reply)
        } catch {
            guard stage == .connecting(entry) else { return }
            stage = .choosing
            fail(error)
        }
    }

    func copied(for id: UUID, openFailed: Bool = false) {
        guard case .open(var progress, let reply) = stage, progress.introduction == id, reply?.phase == .waiting,
              progress.handoff != .connected, progress.handoff != .expired else { return }
        progress.handoff = openFailed ? .openFailed : .copied
        update(progress, reply)
    }

    // MARK: - 読む

    func refresh() async {
        guard case .open(let progress, _) = stage, progress.handoff != .expired, allowed, choices.isEmpty, let store else { return }
        revision += 1
        let current = revision
        do {
            let reply = try await store.api.introduction(progress.introduction)
            guard revision == current, !Task.isCancelled else { return }
            if reply.phase == .waiting, progress.link != nil, progress.handoff != .ready,
               !connections.contains(where: { $0.id == progress.connection }) {
                await store.agentConnections.reload(offerPairingIfEmpty: false)
                guard revision == current, !Task.isCancelled else { return }
            }
            if trouble != .notKept { trouble = nil }
            await receive(reply)
        } catch {
            guard revision == current, !Task.isCancelled, isReading(progress.introduction) else { return }
            if case APIClient.Failure.server(404, _) = error, let link = progress.link, link.expiresAt <= .now {
                var ended = progress
                ended.handoff = .expired
                ended.link = nil
                trouble = nil
                update(ended, nil)
                return
            }
            fail(error)
        }
    }

    /// 「今日」を開いたとき。届いた答えを読み、無ければまだ答えていない AI に聞いておく。
    func catchUp() async {
        await refresh()
        await askUnheard()
    }

    /// 終了して開き直した直後に一度だけ、もとの画面を出す。
    func reopens() -> Bool {
        defer { interrupted = false }
        return interrupted && isOpen && allowed
    }

    private func isReading(_ id: UUID) -> Bool {
        guard case .open(let progress, _) = stage else { return false }
        return progress.introduction == id
    }

    private func receive(_ reply: Introduction) async {
        guard case .open(var progress, _) = stage, progress.introduction == reply.id, let store else { return }
        let seen = reply.masked(by: NameMask(ownNames: [store.profile?.displayName ?? ""]))
        if seen.phase != .waiting {
            progress.link = nil
        } else if progress.link != nil, connections.contains(where: { $0.id == progress.connection }) {
            progress.handoff = .connected
            progress.link = nil
        }
        if !seen.awaitsAgent, Set(seen.turns.map(\.question)) == Set(Introduction.Question.allCases) { markHeard(progress.connection) }
        do {
            for turn in seen.turns where turn.question != .tasks {
                for item in turn.items where item.answer.kept && !progress.kept.contains(item.id) {
                    try store.memory.keep(item, for: turn.question, from: seen.client)
                    progress.kept.append(item.id)
                    changed.insert(turn.question)
                }
            }
        } catch {
            trouble = .notKept
        }
        let known = introduction?.candidates.map(\.id) ?? []
        if seen.candidates.map(\.id) != known { changed.insert(.tasks) }
        update(progress, seen)
        if queue.isEmpty { await reflect() }
    }

    private func update(_ progress: IntroductionProgress, _ introduction: Introduction?) {
        if case .open(let previous, _) = stage, previous != progress { save(progress) }
        stage = .open(progress, introduction)
    }

    private func save(_ progress: IntroductionProgress?) {
        do {
            try store?.database.save(progress)
        } catch {
            Store.logger.error("introduction_progress_save_failed")
        }
    }

    /// 用件の候補か計画の条件が変わったら、タスクと今日の計画を読み直す。
    /// 相手が話し終えると、答えを読みに行っていた画面の処理は取り消される。読み直しは巻き込まれずに終える。
    private func reflect() async {
        guard !changed.isDisjoint(with: [.tasks, .routine, .rhythm]) else { return }
        changed = []
        await Task { [store] in await store?.refreshPlan(reloadingTasks: true) }.value
    }

    func saw(_ count: Int) {
        guard case .open(var progress, let introduction) = stage, count > progress.shown else { return }
        progress.shown = count
        update(progress, introduction)
    }

    // MARK: - 選ぶ

    /// 用件は見送りだけを受ける。タスクにするのは、通話か確認の画面で合意してから。
    func answer(_ items: [Introduction.Item], accept: Bool) {
        let tasks = accept ? introduction?.tasks.map(\.id) ?? [] : []
        let fresh = items.filter { $0.answer == .pending && choices[$0.id] == nil && !tasks.contains($0.id) }
        guard !fresh.isEmpty, allowed else { return }
        revision += 1
        trouble = nil
        for item in fresh {
            choices[item.id] = accept
            queue.append(.init(item: item.id, accept: accept, text: item.text))
        }
        guard sending == nil else { return }
        sending = Task {
            await sendChoices()
            sending = nil
        }
    }

    func waitForChoices() async { await sending?.value }

    /// 通話へ進む前に、見送っていない残りの答えを反映する。届かないか残せなければ、進まず本人に任せる。
    func acceptRest() async -> Bool {
        guard unanswered > 0 else { return true }
        answer(introduction?.pending ?? [], accept: true)
        await waitForChoices()
        return unanswered == 0 && trouble == nil
    }

    /// 1 件ずつ送る。届かなかった答えは送り直さず、押す前に戻して本人に任せる。
    private func sendChoices() async {
        while let next = queue.first, case .open(let progress, _) = stage, let store {
            do {
                let reply = try await store.api.answerIntroduction(progress.introduction, next)
                guard queue.first == next else { return }
                queue.removeFirst()
                choices[next.item] = nil
                await receive(reply)
            } catch {
                guard queue.first == next else { return }
                forgetChoices()
                fail(error)
                if case APIClient.Failure.server(409, _) = error { await refresh() }
            }
        }
    }

    private func forgetChoices() {
        queue = []
        choices = [:]
    }

    // MARK: - 終える

    /// 対話を閉じ、サーバーに残った答えの本文も消す。このiPhoneに残した分と AI の接続はそのまま。
    func close() async {
        guard case .open(let progress, _) = stage else { return }
        abandon()
        do {
            try await store?.api.closeIntroduction(progress.introduction)
        } catch {
            Store.logger.notice("introduction_close_left_to_expiry")
        }
    }

    /// 同意を取り消したとき。サーバーの側は、同意の取り消しで消える。
    func abandon() {
        revision += 1
        forgetChoices()
        trouble = nil
        stage = .choosing
        save(nil)
    }

    private func fail(_ error: Error) {
        switch error {
        case APIClient.Failure.signedOut, APIClient.Failure.server(403, _):
            trouble = .refused
        case APIClient.Failure.server(404, _), APIClient.Failure.server(410, _):
            let done = settled
            abandon()
            trouble = done ? nil : .expired
        case APIClient.Failure.server(429, _):
            trouble = .crowded
        case is DecodingError, APIClient.Failure.server(502, "invalid_link"):
            trouble = .unreadable
        default:
            trouble = .interrupted
        }
    }
}
