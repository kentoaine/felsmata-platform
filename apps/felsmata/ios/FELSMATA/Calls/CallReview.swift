import SwiftUI

enum ReviewGroup: String, CaseIterable {
    case task = "タスク候補", plan = "計画の変更案", memory = "覚えていること"

    init?(wire: String) {
        switch wire {
        case "task": self = .task
        case "plan": self = .plan
        case "memory": self = .memory
        default: return nil
        }
    }

    var wire: String {
        switch self {
        case .task: "task"
        case .plan: "plan"
        case .memory: "memory"
        }
    }

    var symbol: String {
        switch self {
        case .task: "checkmark.square"
        case .plan: "arrow.left.arrow.right"
        case .memory: "lock"
        }
    }

    var color: Color {
        switch self {
        case .task: Theme.action
        case .plan: Theme.blue
        case .memory: Theme.lavender
        }
    }
}

struct ReviewItem: Identifiable, Equatable {
    let id: UUID
    let group: ReviewGroup
    var title: String
    let note: String
    /// 「進め方」の変更。持つ項目は記憶とは分けて出し、端末の記憶には入れない。
    let weight: WeightChangeDTO?
    let callRule: CallPreference?
    var localBlock: LifeBlock?
    let isRest: Bool
    private(set) var plannedStart: Date?
    let memoryChange: MemoryChangeDTO?
    let memoryQuestion: String?
    private(set) var canApply = true
    private(set) var reportedProgress: ProgressNote?
    private(set) var isProgress = false
    private(set) var candidateID: UUID?
    private(set) var needsConfirmation = false
    private(set) var decision: CallTaskDecision?
    var verifiedProposal: Bool { candidateID != nil && !needsConfirmation }
    var pause: CallProgressPause?
    var on = true {
        didSet { if !on { pause?.selected = false } }
    }

    var isWorkStyle: Bool { group == .memory && weight != nil }
    var isPlacement: Bool { group == .memory && localBlock != nil }

    var placementSymbol: String {
        guard case let .event(rule) = localBlock?.schedule else { return "repeat" }
        return rule.direction == .before ? "arrow.left" : "arrow.right"
    }

    init?(_ item: CallItemDTO, calendar: Calendar = .current, blocks: [LifeBlock] = [],
          readEvents: ((Date, Date) -> [BusyInterval])? = nil) {
        guard let group = ReviewGroup(wire: item.itemGroup), item.detail.acceptsTaskDecision(in: group) else { return nil }
        if let id = item.detail.candidateId {
            let detail = item.detail
            guard group == .plan, detail.taskId != nil, detail.actionProgress == nil,
                  detail.restMinutes == nil, detail.oneOff == nil, detail.invalidDue != true,
                  detail.startAt.flatMap(Timestamp.parse) != nil || detail.dueAt.flatMap(Timestamp.parse) != nil else { return nil }
            candidateID = id
        }
        let count = item.detail.actionCount
        if let count {
            guard count > 0, group != .memory, item.detail.oneOff == nil, item.detail.restMinutes == nil else { return nil }
        }
        if let change = item.detail.weight {
            guard group == .memory, WorkStyle.supports(change) else { return nil }
        }
        id = item.id
        self.group = group
        weight = group == .memory ? item.detail.weight : nil
        memoryQuestion = item.detail.memoryInfo?.question
        if let previous = item.detail.memoryInfo?.replacement {
            guard previous.target == .memory else { return nil }
            let change = item.detail.memoryChange ?? .init(action: .update, id: previous.id, before: previous.before)
            guard change.action == .update, change.id == previous.id, change.before == previous.before else { return nil }
            memoryChange = change
        } else {
            memoryChange = item.detail.memoryChange
        }
        isRest = item.detail.restMinutes != nil
        if let progress = item.detail.actionProgress {
            let action = progress.actionTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            guard group == .plan, !action.isEmpty, let taskID = item.detail.taskId,
                  ActionCheckpoint(rawValue: progress.previous) != nil, progress.previous < progress.percent,
                  let checkpoint = ActionCheckpoint(rawValue: progress.percent),
                  count == nil, item.detail.dueAt == nil, item.detail.invalidDue != true, item.detail.startAt == nil,
                  item.detail.oneOff == nil, !isRest, item.detail.placementRule == nil,
                  item.detail.callRule == nil, memoryChange == nil, item.detail.weight == nil else { return nil }
            callRule = nil
            localBlock = nil
            reportedProgress = ProgressNote(task: taskID, action: progress.actionId, percent: progress.percent)
            isProgress = true
            title = item.title
            let label = "\(checkpoint.title)（\(progress.percent)%）"
            note = action == title ? label : "\(action)・\(label)"
            return
        }
        if let plan = item.detail.oneOff {
            let name = item.title.trimmingCharacters(in: .whitespacesAndNewlines)
            guard group == .plan, !name.isEmpty, !isRest, memoryChange == nil, item.detail.placementRule == nil,
                  item.detail.weight == nil, item.detail.callRule == nil, item.detail.taskId == nil,
                  item.detail.taskTitle == nil, item.detail.dueAt == nil, item.detail.minutes == nil,
                  item.detail.kind == nil, item.detail.quantity == nil, item.detail.lasting != true,
                  let start = item.detail.startAt.flatMap(Timestamp.parse) else { return nil }
            let end: Date
            if let text = plan.endAt {
                guard let date = Timestamp.parse(text), date > start else { return nil }
                end = date
            } else {
                end = start.addingTimeInterval(LifeBlock.oneOffDuration)
            }
            let fixed = readEvents?(start, end) ?? []
            guard !fixed.contains(where: { $0.noTaskOnly != true && $0.start == start }),
                  !blocks.contains(where: { block in
                      guard case let .once(from, _) = block.schedule else { return false }
                      return from == start && block.name == name && block.blocksTasks && block.blocksCalls
                  }) else { return nil }
            let schedule = LifeBlock.Schedule.once(start: start, end: end)
            localBlock = LifeBlock(id: id, kind: .other, name: name, schedule: schedule)
            callRule = nil
            title = name
            note = schedule.summary
            return
        }
        if let placement = item.detail.placementRule {
            guard group == .memory, weight == nil, memoryChange == nil, item.detail.callRule == nil,
                  item.detail.restMinutes == nil, item.detail.taskId == nil, item.detail.taskTitle == nil,
                  item.detail.startAt == nil, item.detail.dueAt == nil, item.detail.minutes == nil,
                  item.detail.kind == nil, item.detail.quantity == nil, item.detail.lasting != false,
                  let block = placement.block(id: id) else { return nil }
            localBlock = block
            callRule = nil
            if case let .event(rule) = block.schedule {
                title = rule.title
                note = rule.conditions
            } else {
                title = block.schedule.summary
                note = ""
            }
            on = false
            return
        }
        if let change = memoryChange {
            guard group == .memory, change.isValid, weight == nil, item.detail.callRule == nil,
                  item.detail.restMinutes == nil, item.detail.taskId == nil, item.detail.taskTitle == nil,
                  item.detail.startAt == nil, item.detail.dueAt == nil,
                  !item.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            callRule = nil
            localBlock = nil
            title = change.action == .remove ? String((change.before ?? item.title).prefix(200)) : item.title
            note = ""
            on = false
            return
        }
        if let minutes = item.detail.restMinutes {
            guard group == .plan, (10...60).contains(minutes), item.detail.taskId == nil, item.detail.taskTitle == nil,
                  let start = item.detail.startAt.flatMap(Timestamp.parse) else { return nil }
            callRule = nil
            localBlock = LifeBlock(id: id, kind: .other, name: "休息", blocksTasks: true, blocksCalls: true,
                                   schedule: .once(start: start, end: start.addingTimeInterval(TimeInterval(minutes * 60))))
            let from = ClockTime.minutes(start, calendar: calendar)
            title = "\(ClockTime.text(minutes: from))–\(ClockTime.text(minutes: from + minutes))"
            note = ""
            on = false
            return
        }
        localBlock = nil
        if group == .memory, let proposal = item.detail.callRule {
            guard weight == nil, let rule = CallPreference(proposal) else { return nil }
            callRule = rule
            if case .missed = rule {
                let label = item.title.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !label.isEmpty, item.detail.taskId == nil, item.detail.taskTitle == nil,
                      item.detail.startAt == nil, item.detail.dueAt == nil, item.detail.minutes == nil else { return nil }
                title = label
            } else {
                title = rule.title
            }
            note = rule.note
            on = false
            return
        }
        callRule = nil
        title = item.title
        decision = group == .memory ? nil : CallTaskDecision(item.detail)
        if group == .task || (group == .plan && (item.detail.taskId != nil || item.detail.taskTitle != nil)) {
            plannedStart = item.detail.startAt.flatMap(Timestamp.parse)
        }
        let stamp = { (text: String?) in
            text.flatMap(Timestamp.parse).map { date in
                let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: date)
                return String(format: "%d/%d %d:%02d", parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0)
            }
        }
        let due = item.detail.noDeadline == true ? "締切なし" : stamp(item.detail.dueAt).map { "締切 \($0)" }
        let start = stamp(item.detail.startAt).map { "▶ \($0)" }
        if group != .memory, item.detail.invalidDue == true || (item.detail.dueAt != nil && due == nil) {
            canApply = false
            on = false
            note = "締切を読み取れません"
            return
        }
        switch group {
        case .task: note = [count.map(TaskCopy.agreed), start, due, item.detail.category].compactMap { $0 }.joined(separator: "・")
        case .plan:
            canApply = due == nil || item.detail.taskId != nil || item.detail.taskTitle != nil
            needsConfirmation = item.detail.needsConfirmation == true
            on = canApply && !needsConfirmation
            let warning = canApply ? nil : "対象が不明で反映できません"
            note = [count.map(TaskCopy.agreed), start, decision?.intake == nil ? due : nil, warning].compactMap { $0 }.joined(separator: "・")
        case .memory: note = ""
        }
    }
}

struct CallProgressPause: Equatable {
    let taskID: UUID
    let day: String
    private let owner: UUID
    let taskTitle: String
    private let progress: CallActionProgressDTO
    var selected = true

    @MainActor
    init?(_ row: CallItemDTO, call: CallDTO, store: Store) {
        guard row.callId == call.id, let owner = store.profile?.userId,
              row.detail.taskTitle == nil || row.detail.taskTitle == row.title,
              let taskID = row.detail.taskId, let progress = row.detail.actionProgress,
              let day = progress.pauseOn, day == Timestamp.planDay(call.startedAt) else { return nil }
        self.owner = owner
        self.taskID = taskID
        self.taskTitle = row.title
        self.day = day
        self.progress = progress
        guard isCurrent(in: store) else { return nil }
    }

    @MainActor
    func isCurrent(in store: Store, afterApproval: Bool = false) -> Bool {
        let now = store.sources.now()
        guard day == Timestamp.planDay(now), store.profile?.userId == owner,
              store.database.owner == nil || store.database.owner == owner, !store.failed,
              let task = store.task(taskID), task.title == taskTitle, store.canChangePause(for: task, at: now),
              !store.replies.isPaused(task, at: now),
              let action = task.pendingAction(progress.actionId), action.title == progress.actionTitle else { return false }
        return action.progressPercent == (afterApproval ? progress.percent : progress.previous)
    }
}

extension Store {
    func reviewItems(_ rows: [CallItemDTO], for call: CallDTO?) -> [ReviewItem] {
        let rows = CallRemember.enabled ? CallRemember.rows(rows, callID: call?.id).filter { $0.accepted == nil } : rows
        let unique = rows.count { $0.detail.actionProgress != nil } == 1
        return rows.compactMap { row in
            guard row.detail.candidateId == nil || row.callId == call?.id else { return nil }
            var item = ReviewItem(row, blocks: lifeBlocks, readEvents: { [sources] in sources.events($0, $1) })
            if unique, let call, item?.isProgress == true {
                item?.pause = CallProgressPause(row, call: call, store: self)
            }
            return item
        }
    }
}

struct ReviewSelection {
    let ids: [UUID]
    let pause: CallProgressPause?
    let latestPlannedStart: Date?
    let rules: [CallPreference]
    let localBlocks: [LifeBlock]
    let memories: [String]
    let memoryChanges: [MemoryIndex.Change]

    init(_ items: [ReviewItem]) {
        let selected = items.filter { $0.canApply && $0.on }
        pause = selected.compactMap(\.pause).first(where: \.selected)
        latestPlannedStart = selected.compactMap(\.plannedStart).max()
        ids = selected.filter { $0.localBlock == nil }.map(\.id)
        rules = selected.compactMap(\.callRule)
        localBlocks = selected.compactMap(\.localBlock)
        let personal = selected.filter { $0.group == .memory && !$0.isWorkStyle && $0.callRule == nil && !$0.isPlacement }
        memories = personal.filter { $0.memoryChange == nil }.map(\.title)
        memoryChanges = personal.compactMap { item in
            guard let change = item.memoryChange else { return nil }
            return MemoryIndex.Change(before: change.before, after: change.action == .remove ? nil : item.title, beforeID: change.id)
        }
    }
}

struct CallProgressPauseRow: View {
    @Binding var pause: CallProgressPause

    var body: some View {
        Toggle(isOn: $pause.selected) {
            VStack(alignment: .leading, spacing: 4) {
                Text("今日はここまでにする").font(.subheadline.weight(.semibold))
                Text("このiPhoneでは「\(pause.taskTitle)」を朝4時まで候補から外します。締切は変わりません。")
                    .font(.caption).foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .monospacedDigit()
            .padding(.vertical, 8)
        }
        .tint(Theme.fill)
        .frame(minHeight: 56)
    }
}

struct MemoryChangeRow: View {
    let change: MemoryChangeDTO
    let title: String
    var question: String?

    var symbol: String {
        switch change.action {
        case .add: "plus"
        case .update: "arrow.right"
        case .remove: "minus"
        }
    }

    var spoken: String {
        switch change.action {
        case .add: "追加、\(title)"
        case .update: question ?? "変更、\(change.before ?? "")から、\(title)へ"
        case .remove: "削除、\(change.before ?? title)"
        }
    }

    var body: some View {
        Group {
            if change.action == .update, let before = change.before {
                MemoryReplacementLabel(before: before, after: title, question: question)
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: symbol)
                        .foregroundStyle(change.action == .remove ? Theme.caution : Theme.lavender)
                        .frame(width: 16)
                    Text(title)
                }
            }
        }
        .font(.subheadline.weight(.semibold))
        .monospacedDigit()
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }
}

struct CallLine: Identifiable, Equatable {
    let id = UUID()
    let fromAI: Bool
    let text: String
}
