import SwiftUI

/// 文章をまとめて渡す画面。貼り付けも、AI からもらった返事も、共有された文章もここから送る。
struct IntakeSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var editing: Bool
    @State private var copied = false
    @State private var showsConsent = false
    let source: ContextIntake.Source

    private var draft: ContextIntake.Draft { store.intake[source] }
    private var allowsAI: Bool { store.profile?.allowsAdditionalAI == true }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    editor
                    if let notice {
                        Text(notice).font(.subheadline).foregroundStyle(Theme.text2)
                    }
                    if source == .paste { requestCard }
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .screenBackground()
            .safeAreaInset(edge: .bottom) { primary }
            .navigationTitle(source == .paste ? "まとめて貼る" : "共有した文章")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
            }
            .navigationDestination(isPresented: $showsConsent) { AIConsentSettings() }
        }
        .presentationDetents([.large])
    }

    private var notice: String? {
        switch draft.phase {
        case .personalData: "AIに渡す前に止めました。名前や住所、連絡先、健康の数値などを取り除いてください。"
        case .failed: "取り込めませんでした。文章は残っています"
        case .nothingFound: "取り出せるものがありませんでした"
        case .editing, .sending: nil
        }
    }

    private var editor: some View {
        @Bindable var intake = store.intake
        return VStack(alignment: .leading, spacing: 12) {
            TextField("やること、予定、いつもの進め方", text: $intake[source].text, axis: .vertical)
                .lineLimit(typeSize.isAccessibilitySize ? 4...8 : 7...12)
                .focused($editing)
                .disabled(draft.phase == .sending)
                .accessibilityLabel("渡す文章")
            HStack {
                PasteButton(payloadType: String.self) { texts in
                    store.intake[source].text = ([draft.body] + texts).filter { !$0.isEmpty }.joined(separator: "\n")
                }
                .labelStyle(.titleAndIcon)
                .buttonBorderShape(.capsule)
                .tint(Theme.track)
                .disabled(draft.phase == .sending)
                Spacer(minLength: 8)
                if draft.length > ContextIntake.Draft.limit {
                    Text("\(draft.length) / \(ContextIntake.Draft.limit)")
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(Theme.text2)
                        .accessibilityLabel("\(ContextIntake.Draft.limit)文字以内にしてください。いま\(draft.length)文字")
                }
            }
        }
        .padding(16)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.cardRadius))
    }

    private var requestCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("普段の AI からもらう", systemImage: "sparkles")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            Text("依頼文を AI に貼り、返事をコピーして戻る").font(.subheadline).foregroundStyle(Theme.text2)
            Button {
                UIPasteboard.general.string = AgentPrompts.shareContext
                copied = true
            } label: {
                Label(copied ? "コピーしました" : "依頼文をコピー", systemImage: copied ? "checkmark" : "doc.on.doc")
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            }
            DisclosureGroup("依頼文を見る") {
                Text(verbatim: AgentPrompts.shareContext)
                    .foregroundStyle(Theme.text2)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 8)
            }
            .font(.footnote)
            .frame(minHeight: 44)
            Divider().overlay(Theme.line)
            NavigationLink {
                AgentSettings()
            } label: {
                HStack {
                    Text("AI とつないでおく")
                    Spacer()
                    Image(systemName: "chevron.right").foregroundStyle(Theme.text3).accessibilityHidden(true)
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(16)
        .card()
    }

    private var primary: some View {
        Button {
            editing = false
            if allowsAI { Task { await store.submitIntake(source) } } else { showsConsent = true }
        } label: {
            HStack(spacing: 8) {
                if draft.phase == .sending { ProgressView().tint(.white) }
                Text(draft.phase == .sending ? "取り込み中" : allowsAI ? "取り込む" : "AI の利用を確認")
            }
            .font(.headline)
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 54)
            .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        }
        .dimmedWhenDisabled(allowsAI && !draft.canSend)
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(Theme.bg)
    }
}

/// 共有シートから届いた文章の知らせと、渡す画面の出し入れ。
private struct ContextIntakeEntry: ViewModifier {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var confirmsDiscard = false

    func body(content: Content) -> some View {
        @Bindable var intake = store.intake
        VStack(spacing: 0) {
            if !intake.shared.isEmpty { banner(count: intake.shared.count) }
            content
        }
        .sheet(item: $intake.presented) { IntakeSheet(source: $0) }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active { store.readSharedInbox() }
        }
    }

    private func banner(count: Int) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
        return HStack(spacing: 4) {
            Button {
                Task { await store.submitShared() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "tray.and.arrow.down.fill").foregroundStyle(Theme.action).accessibilityHidden(true)
                    layout {
                        Text("共有から\(count)件").monospacedDigit().frame(maxWidth: .infinity, alignment: .leading)
                        Text("取り込む").foregroundStyle(Theme.action)
                    }
                }
                .font(.subheadline.weight(.semibold))
                .padding(.vertical, typeSize.isAccessibilitySize ? 12 : 0)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            Button { confirmsDiscard = true } label: {
                Image(systemName: "xmark")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text3)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("共有した文章を捨てる")
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .card()
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(Theme.bg)
        .confirmationDialog("共有した文章を捨てますか？", isPresented: $confirmsDiscard, titleVisibility: .visible) {
            Button("捨てる", role: .destructive) { store.discardShared() }
            Button("キャンセル", role: .cancel) {}
        }
    }
}

extension View {
    func contextIntake() -> some View { modifier(ContextIntakeEntry()) }
}
