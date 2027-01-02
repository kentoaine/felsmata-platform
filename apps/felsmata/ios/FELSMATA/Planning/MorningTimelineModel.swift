import Foundation
import Observation

struct MorningProposal: Codable, Equatable {
    enum State: String, Codable { case draft, approved, withdrawn }
    struct Current: Codable { let current: MorningProposal? }
    struct Version: Codable, Equatable {
        let proposalId: UUID
        let version: Int
        let inputVersion: String
    }
    struct Work: Codable, Equatable, Identifiable {
        let id: String
        let taskId, actionId: UUID
        let start, end: Double
        let fixed: Bool
        var from: Date { Date(timeIntervalSince1970: start / 1000) }
        var until: Date { Date(timeIntervalSince1970: end / 1000) }
        var minutes: Int { Int(((end - start) / 60_000).rounded()) }
        func movable(at now: Date) -> Bool { !fixed && from > now && until > from }
    }

    let proposalId: UUID
    let version: Int
    let inputVersion, date, timeZone: String
    let state: State
    let slots, approvedSlots: [Work]
    let remainingMinutes: Int
    let withdrawn, withdrawnTasks: [UUID]
    var expected: Version { Version(proposalId: proposalId, version: version, inputVersion: inputVersion) }
    var minutes: Int { slots.reduce(0) { $0 + $1.minutes } }
    func matches(_ now: Date) -> Bool { date == Timestamp.planDay(now) && timeZone == "Asia/Tokyo" }

    struct Change: Encodable {
        enum Kind: String, Encodable { case move, shorten, restore }
        let kind: Kind
        let slotId: String
        var start: Date?
        var minutes: Int?
    }
    enum Action: String { case draft, adjust, approve, withdraw }
    struct Request: Encodable {
        let operationId: UUID
        let expected: Version?
        var day: DayInput?
        var change: Change?
        var date: String?
        var actionId: UUID?
    }
}

/// 端末の通知はサーバーの応答を待たずに止める。名前や予定の内容は残さない。
struct MorningMute: Codable {
    var date: String
    var all = false // 旧版で保存した一日分の停止
    var approved: [MorningProposal.Work]?
    var withdrawal: MorningWithdrawal?
    var changedDraft: Bool?
    var actions = Set<UUID>()
    var tasks = Set<UUID>()

    func contains(_ task: UUID, _ action: UUID?) -> Bool {
        all || tasks.contains(task) || action.map(actions.contains) == true
    }

    static func key(_ owner: UUID) -> String { "morning.withdraw.\(owner.uuidString)" }
    static func read(_ owner: UUID?, at now: Date) -> Self {
        let day = Timestamp.planDay(now)
        guard let owner, let data = UserDefaults.standard.data(forKey: key(owner)),
              let saved = try? JSONDecoder().decode(Self.self, from: data), saved.date == day else { return Self(date: day) }
        return saved
    }

    func save(_ owner: UUID) {
        UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Self.key(owner))
    }
}

@MainActor @Observable
final class MorningTimelineModel {
    nonisolated static let enabled = Bundle.main.object(forInfoDictionaryKey: "FELSMATA_MORNING_TIMELINE") as? Bool == true
    static let path = "/v1/plan/today/"
    private(set) var proposal: MorningProposal?
    private(set) var previous: MorningProposal?
    let enabledForStore: Bool
    init(enabled: Bool = MorningTimelineModel.enabled) { enabledForStore = enabled }

    private(set) var unavailable = false
    var withdrawalPending: Bool { pending?.0 == .withdraw }
    private(set) var busy = false
    private(set) var message: String?
    private(set) var checkedAt: Date?
    private(set) var anchor: Date?
    private(set) var pending: (MorningProposal.Action, MorningProposal.Request)?
    private var owner: UUID?
    private var consent: String?
    private var placeAllowed = false
    private var day = ""

    func valid(_ store: Store) -> Bool {
        owner != nil && owner == store.profile?.userId && !store.schedulingStopped
            && (store.database.owner == nil || store.database.owner == owner)
            && day == Timestamp.planDay(store.sources.now())
    }

    func load(_ store: Store) async {
        guard !busy else { return }
        if !valid(store) {
            proposal = nil
            previous = nil
            checkedAt = nil
            pending = nil
            anchor = nil
            owner = store.profile?.userId
            day = Timestamp.planDay(store.sources.now())
            unavailable = false
            message = nil
            if let saved = MorningMute.read(owner, at: store.sources.now()).withdrawal,
               saved.owner == owner, saved.date == day {
                pending = (.withdraw, saved.request)
            }
        }
        guard valid(store) else { return }
        busy = true
        defer { busy = false }
        do {
            let latest: MorningProposal.Current = try await store.api.get(Self.path + "proposal")
            guard valid(store) else { return }
            unavailable = false
            await receive(latest.current, store: store)
            guard valid(store) else { return }
            if pending == nil { message = nil }
        } catch APIClient.Failure.server(404, _) {
            guard valid(store) else { return }
            unavailable = true
            message = nil
            proposal = nil
        } catch { message = "今日の予定案を取得できませんでした。再読み込みしてください。" }
    }

    private func receive(_ value: MorningProposal?, store: Store) async {
        let now = store.sources.now()
        let previousSlots = MorningMute.read(owner, at: now).approved ?? []
        updateProposal(value, store: store, now: now)
        // 移動後の時刻でサーバーが照合できるよう、確定枠が変わった時だけ通話計画も同期する。
        let slots = value?.approvedSlots ?? []
        let syncCalls = !slots.isEmpty && slots != previousSlots && value?.matches(now) == true
            && store.currentPlan(at: now) != nil
        await store.syncPlanReminders(at: now, syncCalls: syncCalls)
    }

    private func updateProposal(_ value: MorningProposal?, store: Store, now: Date) {
        guard let owner, value?.matches(now) != false else {
            proposal = nil
            anchor = nil
            return
        }
        if value?.expected != proposal?.expected {
            previous = proposal
            anchor = nil
        }
        checkedAt = now
        proposal = value
        var mute = MorningMute.read(owner, at: now)
        defer {
            mute.save(owner)
            store.rebuild(now: now, replaceEmptyTimeline: true)
        }
        if value?.state == .withdrawn {
            mute.actions.formUnion((mute.approved ?? []).map(\.actionId))
        }
        mute.approved = value?.approvedSlots
        mute.changedDraft = value.map { $0.state == .draft && !$0.approvedSlots.isEmpty && $0.slots != $0.approvedSlots }
        guard let value else { return }
        if let saved = mute.withdrawal, saved.owner == owner {
            if value.state == .withdrawn || saved.actionId.map(value.withdrawn.contains) == true {
                mute.withdrawal = nil
                pending = nil
                message = nil
            } else if saved.expected != value.expected {
                // 競合した版を自動で承認せず、最新の内容を表示して再送を待つ。
                let updated = MorningWithdrawal(owner: owner, date: day, operationId: UUID(), expected: value.expected,
                    actionId: saved.actionId, taskId: saved.taskId, slotId: saved.slotId)
                mute.withdrawal = updated
                pending = (.withdraw, updated.request)
                message = "予定が変わりました。最新の内容を確認して取り下げを再送してください。"
            }
        }
        mute.actions.formUnion(value.withdrawn)
        mute.tasks.formUnion(value.withdrawnTasks)
    }

    func send(_ action: MorningProposal.Action, store: Store, change: MorningProposal.Change? = nil,
              withdrawing work: MorningProposal.Work? = nil) async {
        guard !busy, pending == nil, valid(store), let owner else { return }
        let now = store.sources.now()
        var request = MorningProposal.Request(operationId: UUID(), expected: proposal?.expected)
        if action == .withdraw {
            guard let proposal, proposal.matches(now) else { return }
            request.date = proposal.date
            request.actionId = work?.actionId
            var mute = MorningMute.read(owner, at: now)
            mute.withdrawal = MorningWithdrawal(owner: owner, date: day, operationId: request.operationId,
                expected: proposal.expected, actionId: work?.actionId, taskId: work?.taskId, slotId: work?.id)
            let affected = work.map { [$0] } ?? (proposal.slots + proposal.approvedSlots)
            mute.actions.formUnion(affected.map(\.actionId))
            mute.save(owner)
            for slot in affected { FocusReminders.withdraw(slot.taskId, actions: [slot.actionId]) }
            store.rebuild(now: now, replaceEmptyTimeline: true)
        } else {
            guard store.sources.calendarAvailable() else { message = "予定を確認できていません"; return }
            guard !store.failed, store.isLoaded else { message = "提案に必要な情報が足りません"; return }
            guard let base = action == .draft ? now : anchor else { message = "再計算してから確認してください"; return }
            store.readPlanCalendar(now: base)
            let input = store.planRequestBody(now: base, for: .today).input
            guard store.sources.calendarAvailable(), input.future?.calendarChecked == true, input.events.count < 60 else {
                message = "予定を確認できていません"
                return
            }
            request.day = input
            request.change = change
        }
        pending = (action, request)
        consent = store.profile?.aiConsentAt
        placeAllowed = store.canSharePlace
        await retry(store)
    }

    func retry(_ store: Store) async {
        guard valid(store), !busy, let (action, request) = pending else { return }
        if action != .withdraw && (consent != store.profile?.aiConsentAt || !store.sources.calendarAvailable()
            || (placeAllowed && !store.canSharePlace)) {
            pending = nil
            anchor = nil
            message = "共有設定を確認してから再計算してください"
            return
        }
        busy = true
        defer { busy = false }
        message = nil
        do {
            let saved: MorningProposal = try await store.api.send("POST", Self.path + action.rawValue, request)
            guard valid(store) else { return }
            guard saved.matches(store.sources.now()) else { return }
            if action != .withdraw { pending = nil }
            await receive(saved, store: store)
            guard valid(store) else { return }
            if action != .withdraw { anchor = request.day?.now }
            if let latest: MorningProposal.Current = try? await store.api.get(Self.path + "proposal"), valid(store),
               latest.current != saved {
                await receive(latest.current, store: store)
            }
        } catch APIClient.Failure.server(409, _) {
            guard valid(store) else { return }
            if action != .withdraw { pending = nil }
            anchor = nil
            let latest: MorningProposal.Current? = try? await store.api.get(Self.path + "proposal")
            guard valid(store) else { return }
            if let latest { await receive(latest.current, store: store) }
            guard valid(store) else { return }
            if action == .withdraw && pending == nil { return }
            message = action == .withdraw ? "最新の案を確認して取り下げを再送してください。"
                : "予定や入力が変わったか、動かせない時間帯です。最新の案を確認して再計算してください。"
        } catch APIClient.Failure.server(let status, _) where status < 500 {
            if action != .withdraw { pending = nil }
            message = action == .withdraw ? "端末では停止しました。サーバーには未反映です。" : "この操作は利用できません。再読み込みしてください。"
        } catch {
            message = action == .withdraw ? "端末では停止しました。サーバーは未確認です。" : "送信結果を確認できません。同じ操作を再送できます。"
        }
    }
}
