import SwiftUI

enum CallRemember {
    @TaskLocal static var enabled: Bool = Bundle.main.object(forInfoDictionaryKey: "FELSMATA_CALL_REMEMBER") as? Bool == true

    /// 再送は同じ項目だけを折り畳む。内容や決定が食い違う行を選ばせない。
    static func rows(_ rows: [CallItemDTO], callID: UUID?) -> [CallItemDTO] {
        guard let callID else { return [] }
        let matching = rows.filter { $0.callId == callID }
        let groups = Dictionary(grouping: matching, by: \.id)
        var seen = Set<UUID>()
        return matching.filter { row in
            seen.insert(row.id).inserted && groups[row.id]?.allSatisfy { $0 == row } == true
        }
    }
}

extension CallSession {
    var reviewIsCurrent: Bool {
        !CallRemember.enabled || (reviewOwner != nil && (store.profile?.userId ?? store.database.owner) == reviewOwner
            && (store.database.owner == nil || store.database.owner == reviewOwner) && !store.schedulingStopped)
    }

    var hasSavedRecord: Bool {
        guard reviewIsCurrent, let callID else { return false }
        return (try? store.database.transcripts(callIds: [callID]).isEmpty) == false
    }
}

extension ReviewItem {
    var receiptAction: String {
        switch decision?.intake {
        case .adopt: return "タスクに追加"
        case .drop: return "候補から除外"
        case nil: break
        }
        switch group {
        case .task: return "タスクを追加"
        case .plan:
            if isRest { return "休息を追加" }
            if localBlock != nil { return "予定を追加" }
            if isProgress { return "進み具合を更新" }
            if plannedStart != nil { return "開始時刻を変更" }
            if let decision {
                return decision.steps.isEmpty && decision.done == nil ? "プロジェクトを変更" : "手順を変更"
            }
            return "計画を変更"
        case .memory:
            if callRule != nil { return "電話の設定を変更" }
            if isWorkStyle { return "進め方を変更" }
            if isPlacement { return "作業を置かない時間を追加" }
            switch memoryChange?.action {
            case .remove: return "記憶を削除"
            case .update: return "記憶を変更"
            case .add, nil: return "記憶を追加"
            }
        }
    }

    var reviewDestination: String {
        if localBlock != nil { return "このiPhone内" }
        if callRule != nil || (group == .memory && !isWorkStyle) { return "本人アカウント・このiPhone" }
        return "本人アカウント"
    }

    func savedTitle(in blocks: [LifeBlock]) -> String {
        guard canRenameBlock else { return title }
        return blocks.first { $0.id == id }?.name ?? title
    }

    var canRenameBlock: Bool { group == .plan && localBlock != nil && !isRest }

    mutating func renameLocalBlock(_ value: String) {
        let name = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canRenameBlock, !name.isEmpty, name.count <= 100 else { return }
        localBlock?.name = name
        title = name
    }
}

struct CallBlockCorrection: View {
    @Binding var item: ReviewItem
    @State private var draft = ""

    var body: some View {
        DisclosureGroup("名前を訂正") {
            TextField("このiPhoneだけの予定名", text: $draft)
            Button("訂正する") { item.renameLocalBlock(draft) }
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.count > 100)
        }
        .onAppear { draft = item.title }
        .padding(.bottom, 8)
    }
}

struct CallRememberView: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scene
    @Bindable var session: CallSession
    @State private var expanded = false
    @State private var removed = Set<UUID>()
    @State private var removalFailed = false
    @State private var editing: LifeBlock?
    @State private var showMemories = false
    @State private var unlocked = UIApplication.shared.isProtectedDataAvailable

    private var notice: UnconfirmedAgreements? {
        store.unconfirmedAgreements.first { $0.id == session.callID }
    }
    private var hasChanges: Bool { !session.items.isEmpty || !session.reflected.isEmpty || notice != nil }
    private var scheduled: Bool { session.kind == .morning || session.kind == .evening }

    var body: some View {
        Group {
            if !session.reviewIsCurrent || scene != .active || !unlocked {
                Button("閉じる", action: close)
            } else if let reason = session.finishFailure {
                CallUnsavedView(session: session, reason: reason)
            } else if !hasChanges || (scheduled && !expanded) {
                VStack(spacing: 20) {
                    if let summary = session.eveningSummary, !summary.isEmpty { Text(verbatim: summary) }
                    CallTimingFeedback(session: session)
                    if hasChanges { Button("今回覚えたこと") { expanded = true } }
                    Button("閉じる", action: close)
                }
                .onAppear { if !hasChanges && session.eveningSummary == nil && store.callFeedback?.sessionID != session.id { close() } }
            } else {
                contents
            }
        }
        .privacySensitive()
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification)) { _ in
            unlocked = false
            editing = nil
            showMemories = false
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
            unlocked = true
        }
    }

    private var contents: some View {
        let selected = session.items.count { $0.canApply && $0.on }
        return VStack(spacing: 12) {
            Text("今回覚えること").font(.title2.bold()).accessibilityAddTraits(.isHeader)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    CallTimingFeedback(session: session)
                    if let notice { UnconfirmedAgreementNotice(notice: notice) }
                    if !session.reflected.isEmpty { receipt }
                    if !session.hasApplied && !session.items.isEmpty {
                        Text(session.selectionLocked ? "端末への保存待ち" : "反映予定").font(.headline)
                        Text("外した項目は反映しません。閉じるだけなら確認待ちのままです。")
                            .font(.subheadline).foregroundStyle(Theme.text2)
                        CallReviewChoices(session: session)
                    }
                    if let reason = session.applyFailure {
                        Label("保存結果を確認できません", systemImage: "exclamationmark.circle")
                        Text(verbatim: reason).font(.footnote)
                    }
                    if let degraded = session.degradedNote { Text(verbatim: degraded).font(.footnote) }
                    if session.decomposeFailedCount > 0 { Text(TaskCopy.failedTasks(session.decomposeFailedCount)) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !session.hasApplied && !session.items.isEmpty {
                PrimaryButton(session.selectionLocked ? "もう一度保存" : "\(selected)件を反映", symbol: "checkmark") {
                    Task { _ = await session.apply() }
                }
                .dimmedWhenDisabled(selected == 0)
                if !session.selectionLocked {
                    Button("すべて見送る") {
                        Task { await session.skipAll(); if session.hasApplied { close() } }
                    }
                }
            }
            Button("閉じる", action: close).frame(minHeight: 44)
        }
        .padding(.top)
        .disabled(session.isApplying)
        .sheet(item: $editing) { block in NavigationStack { LifeBlockEditor(block: block) } }
        .sheet(isPresented: $showMemories) { NavigationStack { MemorySettings() } }
    }

    private var receipt: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("反映済み").font(.headline)
            ForEach(session.reflected) { item in
                VStack(alignment: .leading, spacing: 4) {
                    Label(item.receiptAction, systemImage: item.section.symbol)
                        .font(.subheadline.bold()).foregroundStyle(item.section.color)
                    if let decision = item.decision {
                        CallTaskDecisionRow(title: item.title, decision: decision, selected: true)
                    } else if let change = item.memoryChange {
                        MemoryChangeRow(change: change, title: item.title, question: nil)
                    } else {
                        Text(verbatim: item.savedTitle(in: store.lifeBlocks)).font(.body.weight(.semibold))
                    }
                    if !item.note.isEmpty {
                        Text(verbatim: item.note).font(.subheadline).monospacedDigit()
                    }
                    Text(removed.contains(item.id) ? "取り消しました" : item.reviewDestination)
                        .font(.caption).foregroundStyle(Theme.text2)
                }
                .accessibilityElement(children: .combine)
                if item.localBlock != nil, let block = store.lifeBlocks.first(where: { $0.id == item.id }) {
                    HStack {
                        if item.canRenameBlock { Button("訂正") { editing = block } }
                        Button("取り消す", role: .destructive) {
                            do {
                                try store.removeLifeBlock(id: item.id)
                                removed.insert(item.id)
                            } catch { removalFailed = true }
                        }
                    }
                }
            }
            if removalFailed { Text("取り消せませんでした") }
            if session.reflected.contains(where: { $0.group == .memory && $0.localBlock == nil }) {
                Button("本人アカウントの記憶を確認・削除") { showMemories = true }
            }
            if session.reflected.contains(where: { $0.group != .memory && $0.localBlock == nil }) {
                Button("タスクを確認・訂正") { store.tab = .tasks; close() }
            }
        }
        .padding(16)
        .card()
    }

    private func close() { store.closeCall(session) }
}
