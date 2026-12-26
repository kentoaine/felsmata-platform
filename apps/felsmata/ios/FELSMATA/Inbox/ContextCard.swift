import SwiftUI

/// 渡された文脈を1件ずつ確かめるカード。推測と本人が話したことを分け、根拠の抜粋を開ける。
struct ContextCard: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showsEvidence = false
    @State private var asksTime = false
    let item: ContextItem

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 8) {
                origin
                if let change = item.replacement {
                    MemoryReplacementLabel(before: change.before, after: item.statement, question: item.question)
                        .font(.headline)
                } else {
                    Text(verbatim: item.question ?? item.statement).font(.headline)
                }
                if let block = item.block {
                    Label(block.schedule.summary, systemImage: "calendar.badge.minus")
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                }
            }
            .accessibilityElement(children: .combine)
            if let evidence = item.evidence { evidenceRow(evidence) }
            if store.intake.failedReply == item.id {
                Text("返事を送れませんでした。もう一度押してください").font(.footnote).foregroundStyle(Theme.text2)
            }
            replies
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .card()
        .sheet(isPresented: $asksTime) {
            ContextTimeSheet(statement: item.statement, block: store.placedBlock(for: item) ?? item.proposedBlock()) { time in
                Task { await store.reply(to: item, accept: true, time: time) }
            }
        }
    }

    private var origin: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            Label(item.kind.label, systemImage: item.kind.symbol).foregroundStyle(Theme.text2)
            if item.isInferred {
                Label("AI の推測", systemImage: "square.dashed").foregroundStyle(Theme.lavender)
            } else {
                Label("話したこと", systemImage: "quote.opening").foregroundStyle(Theme.text2)
            }
        }
        .font(.caption.weight(.semibold))
    }

    @ViewBuilder private func evidenceRow(_ evidence: String) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { showsEvidence.toggle() }
        } label: {
            HStack(spacing: 4) {
                Text("根拠")
                Image(systemName: showsEvidence ? "chevron.up" : "chevron.down").accessibilityHidden(true)
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.text2)
            .frame(minWidth: 44, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(showsEvidence ? "展開中" : "折りたたみ中")
        if showsEvidence {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: evidence)
                if let label = item.sourceLabel { Text(verbatim: label).foregroundStyle(Theme.text3) }
            }
            .font(.footnote)
            .foregroundStyle(Theme.text2)
            .accessibilityElement(children: .combine)
        }
    }

    private var replies: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            answer("ちがう") { await store.reply(to: item, accept: false) }.tint(Theme.text2)
            if item.needsTime {
                answer("時刻を選ぶ") { asksTime = true }
            } else {
                answer(item.replacement == nil ? "そう" : "置き換える") { await store.reply(to: item, accept: true) }
                    .accessibilityHint(item.block == nil ? "" : "この時間には作業を置きません")
            }
        }
        .buttonStyle(.bordered)
        .dimmedWhenDisabled(store.intake.replying != nil)
    }

    private func answer(_ title: String, _ action: @escaping @MainActor () async -> Void) -> some View {
        Button {
            Task { await action() }
        } label: {
            Text(title).font(.headline).frame(maxWidth: .infinity, minHeight: 32)
        }
        .frame(minHeight: 44)
    }
}

struct MemoryReplacementLabel: View {
    let before: String
    let after: String
    let question: String?

    var body: some View {
        Text("\(Text(verbatim: before).foregroundStyle(Theme.text2)) \(Image(systemName: "arrow.right")) \(Text(verbatim: after))")
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(Text(verbatim: question ?? "\(before)から、\(after)に変更しますか？"))
    }
}

/// 時刻の届いていない予定に、本人が時刻を添えて受け入れる画面。
private struct ContextTimeSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var draft: LifeBlockDraft
    let statement: String
    let save: (LifeBlock) -> Void

    init(statement: String, block: LifeBlock, save: @escaping (LifeBlock) -> Void) {
        self.statement = statement
        self.save = save
        _draft = State(initialValue: LifeBlockDraft(block: block))
    }

    var body: some View {
        NavigationStack {
            SettingsPage(title: "いつですか") {
                Section {
                    LifeBlockTimeFields(draft: $draft)
                } header: {
                    Text(verbatim: statement)
                } footer: {
                    Text(draft.scheduleNote ?? "この時間には作業を置きません")
                }
                .listRowBackground(Theme.surface2)
            }
            .onChange(of: draft.start) { old, new in draft.end += new.timeIntervalSince(old) }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("決定") {
                        save(draft.block)
                        dismiss()
                    }
                    .disabled(!draft.block.isValid)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

extension ContextItem.Kind {
    var label: String {
        switch self {
        case .routine: "決まった予定"
        case .commitment: "その日の予定"
        case .preference: "時間と場所の好み"
        case .workStyle: "進め方"
        case .project: "進行中の仕事"
        }
    }

    var symbol: String {
        switch self {
        case .routine: "repeat"
        case .commitment: "calendar"
        case .preference: "clock"
        case .workStyle: "slider.horizontal.3"
        case .project: "folder"
        }
    }
}
