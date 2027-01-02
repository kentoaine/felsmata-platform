import SwiftUI

struct MorningTimeline: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var model: MorningTimelineModel { store.morningTimeline }
    @State private var withdrawDay = false

    private struct Row {
        let start: Date
        let end: Date
        let title: String
        var work: MorningProposal.Work?
    }

    private func name(_ work: MorningProposal.Work) -> String {
        guard let task = store.task(work.taskId) else { return "作業（詳細未取得）" }
        return task.pendingAction(work.actionId)?.title ?? task.title
    }

    private func rows(_ proposal: MorningProposal) -> [Row] {
        var result = proposal.slots.map { Row(start: $0.from, end: $0.until, title: name($0), work: $0) }
        let now = store.sources.now()
        guard let window = LifeBlockSchedule.planWindow(now: now) else { return result }
        if store.sources.calendarAvailable() {
            let schedule = LifeBlockSchedule.plan(calendarEvents: store.events, blocks: store.lifeBlocks, now: now)
            for event in Timeline.events(schedule.events, in: window) {
                let block = schedule.localBlocks.first { $0.start == event.start && $0.end == event.end }
                let local = store.lifeBlocks.first { $0.id == block?.blockID }?.name
                let label = event.title.isEmpty ? local ?? "" : event.title
                result.append(Row(start: event.start, end: event.end, title: label.isEmpty ? "固定予定" : label))
            }
        }
        for block in store.currentPlan(at: now)?.blocks ?? [] where block.kind == "break" && window.contains(block.startDate)
            && !proposal.slots.contains(where: { $0.from < block.endDate && $0.until > block.startDate }) {
            result.append(Row(start: block.startDate, end: block.endDate, title: "休息"))
        }
        return result.sorted { $0.start < $1.start }
    }

    private func time(_ date: Date) -> String {
        let calendar = Timestamp.planCalendar
        let next = Timestamp.day(date, calendar: calendar) != model.proposal?.date
        return (next ? "翌" : "") + ClockTime.text(minutes: ClockTime.minutes(date, calendar: calendar))
    }

    var body: some View {
        NavigationStack {
            List {
                if model.withdrawalPending && model.valid(store) {
                    Text("端末では停止・サーバー未反映。着手の電話はまだ鳴ることがあります。")
                }
                if model.unavailable {
                    Text("利用準備中")
                } else {
                    Section {
                        Text("別に約束した着手の電話は、仮案を作っても確定しても続きます。確定した枠で作業を始めていないときは、設定に応じて電話がかかります。")
                            .font(.subheadline).foregroundStyle(Theme.text2)
                        if store.shortage != nil { Text("今の計画では締切に間に合わない可能性があります") }
                        if !store.sources.calendarAvailable() { Text("予定を確認できていません") }
                        if model.busy { ProgressView("今日の予定を確認中…") }
                        if let message = model.message { Text(message).foregroundStyle(Theme.caution) }
                        if let date = model.checkedAt, model.valid(store) { Text("確認時刻 \(date, style: .time)").font(.caption) }
                        if model.pending != nil && model.valid(store) {
                            Button("同じ操作を再送") { Task { await model.retry(store) } }
                        }
                        Button("再読み込み") { Task { await model.load(store) } }
                    }
                    if model.valid(store), let proposal = model.proposal {
                        if proposal.state == .withdrawn {
                            Text("今日の予定案は取り下げました")
                        } else {
                            Section {
                                summary(proposal)
                                ForEach(Array(rows(proposal).enumerated()), id: \.offset) { _, row in
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text("\(time(row.start)) – \(time(row.end))").monospacedDigit().font(.subheadline)
                                        Text(row.title).font(.body.weight(.semibold))
                                        if let work = row.work {
                                            controls(work, proposal: proposal)
                                        } else {
                                            Text("固定").font(.caption).foregroundStyle(Theme.text2)
                                        }
                                    }
                                    .padding(.vertical, 4)
                                }
                            } header: { Text(model.withdrawalPending ? "取り下げ送信待ち" : proposal.state == .approved ? "確定" : "仮案") }
                            changes(proposal)
                            Section {
                                draftButton
                                if proposal.state == .draft && !proposal.slots.isEmpty {
                                    Button("この予定で進める") { Task { await model.send(.approve, store: store) } }
                                        .disabled(model.anchor == nil || !store.sources.calendarAvailable() || hasStarted(proposal))
                                }
                                Button("今日は使わない", role: .destructive) { withdrawDay = true }
                            }
                            .disabled(model.pending != nil)
                        }
                    } else if model.valid(store), model.checkedAt != nil, model.message == nil {
                        draftButton
                    }
                }
            }
            .disabled(model.busy)
            .privacySensitive()
            .navigationTitle("今日の予定")
            .toolbar { Button("閉じる") { dismiss() } }
            .confirmationDialog("今日の全枠を取り下げます。該当する工程の端末通知と、別に約束した分を含む今日の着手の電話がすべて止まります。今日は元に戻せません。", isPresented: $withdrawDay, titleVisibility: .visible) {
                Button("取り下げる", role: .destructive) { Task { await model.send(.withdraw, store: store) } }
            }
            .task(id: store.profile?.userId) {
                await model.load(store)
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(15)) } catch { return }
                    if !model.valid(store), store.profile != nil { await model.load(store) }
                }
            }
        }
    }

    private var draftButton: some View {
        Button(model.proposal == nil ? "仮案を作る" : "再計算して新しい案を見る") {
            Task { await model.send(.draft, store: store) }
        }
        .disabled(model.pending != nil || !store.sources.calendarAvailable())
    }

    private func hasStarted(_ proposal: MorningProposal) -> Bool {
        proposal.slots.contains { !$0.fixed && $0.from <= store.sources.now() }
    }

    @ViewBuilder private func summary(_ proposal: MorningProposal) -> some View {
        if proposal.slots.isEmpty {
            Text("今日の作業の提案はありません")
        } else {
            Text(model.withdrawalPending ? "取り下げ前の予定" : proposal.state == .approved ? "今日は\(proposal.minutes)分進めます" : "今日は\(proposal.minutes)分進める案です")
            if model.anchor == nil || hasStarted(proposal) { Text("変更・確定するには再計算してください").font(.footnote) }
        }
        if proposal.remainingMinutes > 0 { Text("残りの作業に戻した時間　\(proposal.remainingMinutes)分") }
    }

    @ViewBuilder private func changes(_ proposal: MorningProposal) -> some View {
        if let old = model.previous, old.slots != proposal.slots {
            Section("変更前の案") { comparison(old.slots) }
        }
        if proposal.state == .draft && !proposal.approvedSlots.isEmpty {
            Section("再承認まで有効な確定枠") { comparison(proposal.approvedSlots) }
        }
    }

    private func comparison(_ slots: [MorningProposal.Work]) -> some View {
        ForEach(slots) { work in Text("\(time(work.from)) – \(time(work.until))　\(name(work))") }
    }

    @ViewBuilder private func controls(_ work: MorningProposal.Work, proposal: MorningProposal) -> some View {
        if work.movable(at: store.sources.now()), store.focus?.taskID != work.taskId {
            MorningWorkEditor(work: work, editable: model.anchor != nil && !hasStarted(proposal)) { change in
                Task { await model.send(.adjust, store: store, change: change) }
            } withdraw: {
                Task { await model.send(.withdraw, store: store, withdrawing: work) }
            }
            .id("\(work.id)-\(proposal.version)")
            .disabled(model.pending != nil)
        } else {
            Text(work.fixed ? "固定" : "開始済み・進行中").font(.caption)
        }
    }
}

private struct MorningWorkEditor: View {
    let work: MorningProposal.Work
    let editable: Bool
    let adjust: (MorningProposal.Change) -> Void
    let withdraw: () -> Void
    @State private var confirming = false

    var body: some View {
        DisclosureGroup("作業を調整") {
            if editable {
                ForEach([-15, 15], id: \.self) { minutes in
                    let date = work.from.addingTimeInterval(Double(minutes * 60))
                    Button(minutes < 0 ? "15分早める" : "15分遅らせる") {
                        adjust(.init(kind: .move, slotId: work.id, start: date))
                    }
                    .disabled(date <= Date.now || Timestamp.planDay(date) != Timestamp.planDay(work.from))
                }
                if (6...185).contains(work.minutes) {
                    Button("5分短くする") { adjust(.init(kind: .shorten, slotId: work.id, minutes: work.minutes - 5)) }
                }
                Button("調整を元に戻す") { adjust(.init(kind: .restore, slotId: work.id)) }
            }
            Button("この工程を今日は取り下げる", role: .destructive) { confirming = true }
                .confirmationDialog("この工程の今日の全枠を取り下げます。この工程の通知と着手の電話は今日は止まり、元に戻せません。", isPresented: $confirming, titleVisibility: .visible) {
                    Button("取り下げる", role: .destructive, action: withdraw)
                }
        }
        .buttonStyle(.borderless)
    }
}
