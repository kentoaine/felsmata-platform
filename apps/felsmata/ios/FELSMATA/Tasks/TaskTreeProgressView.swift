import SwiftUI

struct TaskTreeProgressView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let destination: ProgressDestination
    @State private var loading = true
    @State private var failed = false
    @State private var saving = false
    @State private var message: String?
    @State private var notes: [UUID: ProgressNote] = [:]
    @State private var references: [ProgressLinks.Link] = []
    @State private var linksFailed = false
    @State private var lastRead: Date?
    @State private var pending: [PendingProgressEdit] = []

    private var localNotice: some View {
        Text("待ちと残り時間の訂正はこのiPhoneだけに保存します。待ちの工程の端末通知は止まります。サーバーの計画や電話は変わりません。")
            .font(.footnote).foregroundStyle(Theme.text2)
    }

    var body: some View {
        NavigationStack {
            List {
                if !store.ownsProgress(destination) {
                    Text("本人を確認できませんでした")
                } else if loading {
                    ProgressView("進み具合を確認中…")
                } else {
                    if failed {
                        Text(lastRead == nil ? "進み具合を取得できませんでした" : "オフライン・前回確認した内容です")
                        Button("もう一度読み込む") { Task { await load() } }
                    }
                    if !pending.isEmpty { unsent }
                    if let message { Text(message).foregroundStyle(Theme.caution) }
                    if let lastRead {
                        Text("確認時刻 \(lastRead, style: .date) \(lastRead, style: .time)").font(.caption)
                        if let start = destination.reminder {
                            if let task = store.task(start.taskID) { daytime(task, start: start) }
                            else { Text("通知のタスクを確認できません") }
                        } else {
                            evening
                        }
                    }
                }
            }
            .refreshable { await load() }
            .disabled(saving)
            .navigationTitle("進み具合")
            .toolbar { Button("閉じる") { dismiss() } }
            .privacySensitive()
            .task(id: destination.id) { await load() }
        }
    }

    private func load() async {
        guard !saving, store.ownsProgress(destination) else { return }
        loading = true
        defer { loading = false }
        do {
            notes = try store.database.progressNotes()
            pending = try store.database.pendingEdits(for: destination.owner)
            try await store.fetchProgress(destination)
            guard store.ownsProgress(destination) else { return }
            notes = try store.database.progressNotes()
            failed = false
            lastRead = store.sources.now()
            references = []
            if let start = destination.reminder, ProgressDestination.readsLinks {
                do {
                    let response: ProgressLinks = try await store.api.get("/v1/tasks/\(start.taskID.uuidString)/links")
                    references = response.references(for: start.taskID)
                    linksFailed = false
                } catch { linksFailed = true }
            }
        } catch {
            guard store.ownsProgress(destination) else { return }
            failed = true
            lastRead = lastRead ?? store.cachedProgressTime(destination)
        }
    }

    @ViewBuilder private func daytime(_ task: TaskItem, start: FocusReminders.Start) -> some View {
        if let target = store.focusTarget(from: start), let node = task.pendingAction(target.nodeID) {
            Section("今の一歩") {
                Text(node.title).font(.headline)
                if let wait = note(task, node).waiting { Text(wait).foregroundStyle(Theme.text2) }
                if !failed, store.progressStart(destination, at: store.sources.now()) == target {
                    Button("始める", systemImage: "play.fill") {
                        let now = store.sources.now()
                        guard store.progressStart(destination, at: now) == target else { return }
                        store.startFocus(from: start, now: now)
                        if store.focus == target { dismiss() }
                    }
                }
            }
        } else if let id = start.nodeID, let node = task.pendingAction(id), let wait = note(task, node).waiting {
            Text("\(node.title)・\(wait)")
        } else if start.nodeID != nil {
            Text("通知の工程は完了済みか、予定が変わっています")
        }
        Section {
            Text(task.title).font(.headline)
            ProgressView(value: task.progress.fraction) { Text("\(task.progress.label) 完了") }
                .accessibilityLabel(task.progress.spoken)
            if task.actions.isEmpty { Text("工程を確認できていません") }
            ForEach(task.tree.actions) { node in
                actionRow(task, node)
            }
        } header: { Text("成果と工程") } footer: {
            localNotice
        }
        if linksFailed { Text("工程の共有先を取得できませんでした") }
        if !references.isEmpty {
            Section("関連する成果") {
                ForEach(references) { link in
                    let incoming = link.to.taskId == task.id
                    let other = incoming ? link.from : link.to
                    let name = store.task(other.taskId)?.title ?? "別の成果"
                    if link.kind == "before" {
                        if incoming && link.prerequisite == "pending" { Text("「\(name)」の完了待ち") }
                        else { Text("「\(name)」と順序の関係があります") }
                    } else {
                        Text("「\(name)」と共通").accessibilityHint("参照のみ")
                    }
                }
            }
        }
    }

    private var evening: some View {
        let now = store.sources.now()
        let day = Timestamp.planDay(now)
        let results = store.tasks.flatMap { task in
            task.actions.compactMap { node -> ProgressResult? in
                let local = notes[node.id]
                if node.reported(on: day, in: task.id, note: local) {
                    return ProgressResult(task: task, node: node, dated: true)
                }
                guard node.inProgress, local?.matches(node, in: task.id) != true || local?.reportedAt == nil else { return nil }
                return ProgressResult(task: task, node: node, dated: false)
            }
        }
        return Group {
            Section("今日の実績") {
                if results.isEmpty { Text("今日の実績は未確認です") }
                ForEach(results) { result in
                    Text(result.task.title).font(.headline)
                    if !result.dated { Text("進行中・記録日は未確認です").font(.caption) }
                    actionRow(result.task, result.node)
                }
                localNotice
            }
            Section("明日の一歩") {
                if let (task, node) = store.tomorrowStep(after: now, notes: notes) {
                    Text(task.title).font(.headline)
                    Text(node.title)
                } else if store.tasks.contains(where: { !$0.isDone && $0.dueAt == nil }) {
                    Text("締切のない作業があります。明日の割り当ては未確認です")
                } else if failed || store.currentPlan(at: now)?.spread == nil || store.tasks.contains(where: { !$0.isDone }) {
                    Text("明日の予定を確認できていません")
                } else {
                    Text("今のところ追加の作業はありません")
                }
            }
        }
    }

    private struct ProgressResult: Identifiable {
        let task: TaskItem
        let node: TaskNode
        let dated: Bool
        var id: UUID { node.id }
    }

    private func note(_ task: TaskItem, _ node: TaskNode) -> ProgressNote {
        if let saved = notes[node.id], saved.matches(node, in: task.id) { return saved }
        return ProgressNote(task: task.id, node: node)
    }

    private func actionRow(_ task: TaskItem, _ node: TaskNode) -> some View {
        let local = note(task, node)
        return VStack(alignment: .leading, spacing: 8) {
            Label(node.title, systemImage: node.done ? "checkmark.circle.fill" : "circle")
                .font(.body.weight(.medium))
            Text(node.done ? "完了" : local.waiting ?? node.progressText ?? "未確認")
                .foregroundStyle(Theme.text2)
            if !destination.evening && !node.done {
                if let minutes = node.remainingEstimate(local, in: task.id) {
                    Text(local.remaining == nil ? "残り約\(minutes)分" : "残り\(minutes)分・端末内")
                } else { Text("残り時間は未確認です") }
            }
            Menu("進み具合を変更") {
                Button(node.done ? "完了を取り消す" : "完了") {
                    save(task, node, patch: .init(done: !node.done))
                }
                if !node.done {
                    if let current = node.checkpoint {
                        ForEach(ActionCheckpoint.allCases.filter { $0 != current }, id: \.rawValue) { value in
                            Button(value.title) { save(task, node, patch: .init(progressPercent: value.rawValue)) }
                        }
                    }
                    ForEach(["返事待ち", "資料待ち", "前の工程待ち"], id: \.self) { reason in
                        Button(reason) { change(local) { $0.waiting = reason } }
                    }
                    if local.waiting != nil { Button("待ちを取り消す") { change(local) { $0.waiting = nil } } }
                    if local.remaining != nil { Button("残りの訂正を取り消す") { change(local) { $0.remaining = nil } } }
                }
            }
            .frame(minHeight: 44)
            if !node.done && !destination.evening {
                ProgressMinutes { value in change(local) { $0.remaining = value } }
            }
        }
        .padding(.vertical, 4)
    }

    private func change(_ original: ProgressNote, update: (inout ProgressNote) -> Void) {
        guard store.ownsProgress(destination), let current = store.task(original.task)?.pendingAction(original.id),
              original.matches(current, in: original.task) else { message = "工程が変わりました。再読み込みしてください"; return }
        var changed = original
        update(&changed)
        guard persist(changed), changed.waiting != original.waiting else { return }
        if changed.waiting != nil { FocusReminders.withdraw(changed.task, actions: [changed.id]) }
        Task { await store.syncPlanReminders(at: store.sources.now(), syncCalls: false) }
    }

    private func persist(_ note: ProgressNote) -> Bool {
        do {
            try store.database.recordProgress(note)
            notes[note.id] = note
            message = nil
        } catch { message = "端末内の記録を更新できませんでした"; return false }
        return true
    }

    private func save(_ task: TaskItem, _ node: TaskNode, patch: TaskNodePatch) {
        guard !saving, store.ownsProgress(destination), store.task(task.id)?.actions.contains(node) == true else { return }
        let edit = PendingProgressEdit(owner: destination.owner, task: task.id, node: node, patch: patch, at: store.sources.now())
        do {
            try store.database.retainEdit(edit)
            pending = try store.database.pendingEdits(for: destination.owner)
        } catch { message = "端末に保存できませんでした"; return }
        deliver(edit, retry: failed)
    }

    private var unsent: some View {
        Section("端末に保存済み・未送信") {
            ForEach(pending) { edit in
                let title = store.task(edit.task)?.actions.first { $0.id == edit.id }?.title ?? "工程"
                let result = edit.done.map { $0 ? "完了" : "完了を取り消す" }
                    ?? edit.percent.flatMap { ActionCheckpoint(rawValue: $0)?.title } ?? "進み具合"
                Text("\(title)・\(result)")
                Button("最新の状態を確認して再送") { deliver(edit, retry: true) }
                    .buttonStyle(.borderless)
                Button("未送信の変更を破棄", role: .destructive) {
                    do {
                        try store.database.removeEdit(edit)
                        pending.removeAll { $0.id == edit.id }
                    } catch { message = "端末内の記録を更新できませんでした" }
                }.buttonStyle(.borderless)
            }
        }
    }

    private func deliver(_ edit: PendingProgressEdit, retry: Bool) {
        guard !saving, store.ownsProgress(destination) else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.sendProgress(edit, destination: destination, retry: retry)
                guard store.ownsProgress(destination) else { return }
                pending = try store.database.pendingEdits(for: destination.owner)
                notes = try store.database.progressNotes()
                message = nil
                lastRead = store.sources.now()
            } catch { message = TaskTreeEdit.message(for: error) }
        }
    }
}

private struct ProgressMinutes: View {
    @State private var text = ""
    let save: (Int) -> Void

    var body: some View {
        DisclosureGroup("残り時間を訂正") {
            TextField("残りの分数", text: $text).keyboardType(.numberPad)
            Button("端末に保存") {
                if let minutes = Int(text), minutes > 0 { save(minutes); text = "" }
            }
            .disabled((Int(text) ?? 0) < 1)
        }
    }
}
