import SwiftUI

/// 「AIと始める」の入れ物。閉じても対話は続き、開き直すと同じ画面に戻る。
struct IntroductionSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var confirmsEnd = false
    @State private var finished = false
    @State private var calls = false
    @State private var showsConsent = false
    /// 初回設定では、設定を保存してから先へ進む。通話を始めるときは真で呼ぶ。
    var onFinish: ((Bool) -> Void)?

    private var talk: IntroductionTalk { store.introduction }
    private var active: Bool { scenePhase == .active && talk.allowed && store.activeCall == nil }
    private var polled: UUID? {
        guard active, case .open(let progress, let introduction) = talk.stage,
              progress.handoff != .expired, introduction?.awaitsAgent != false else { return nil }
        return progress.introduction
    }

    var body: some View {
        NavigationStack {
            content
                .navigationDestination(isPresented: $showsConsent) { AIConsentSettings() }
                .onChange(of: talk.allowed) { showsConsent = false }
                .navigationTitle("AIと始める")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
                    if talk.isOpen, !talk.settled {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("やめる", systemImage: "xmark.circle") { confirmsEnd = true }
                                .accessibilityIdentifier("introduction-end")
                        }
                    }
                }
                .confirmationDialog("この会話をやめますか？", isPresented: $confirmsEnd, titleVisibility: .visible) {
                    Button("やめる", role: .destructive) { Task { await talk.close() } }
                    Button("戻る", role: .cancel) {}
                } message: {
                    Text("選んでいない答えは消えます。反映した分とタスク候補、AIの接続は残ります。")
                }
        }
        .opacity(scenePhase == .active ? 1 : 0)
        .onDisappear {
            if finished || talk.settled { Task { await talk.close() } }
            if calls { store.startCall(.intake) }
        }
        .task(id: active) {
            guard active else { return }
            await store.agentConnections.reload(offerPairingIfEmpty: false)
        }
        .task(id: polled) {
            while polled != nil, !Task.isCancelled {
                await talk.refresh()
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
            }
        }
    }

    @ViewBuilder private var content: some View {
        if !talk.allowed {
            IntroductionConsent(again: store.profile?.hasOutdatedAIConsent == true) { showsConsent = true }
        } else if talk.canChoose {
            AgentChooser(talk: talk)
        } else {
            switch talk.stage {
            case .choosing, .connecting:
                AgentChooser(talk: talk)
            case .open(let progress, let introduction) where progress.handoff == .expired || introduction?.phase == .waiting:
                AgentHandoffView(talk: talk, progress: progress)
            case .open(let progress, .none):
                VStack(spacing: 16) {
                    OwlAvatar(size: 104)
                    ProgressView()
                    if let trouble = talk.trouble { TalkTrouble(trouble: trouble) { Task { await talk.refresh() } } }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .screenBackground()
                .accessibilityLabel("\(progress.entry.title) との会話を読み込んでいます")
            case .open(let progress, .some(let introduction)):
                TalkView(talk: talk, introduction: introduction, shown: progress.shown, active: active, api: store.api, finish: finish)
                    .id(introduction.id)
            }
        }
    }

    /// 通話の画面は、このシートが閉じてから出す。答え残しがあれば、対話は開いたままにする。
    private func finish(calling: Bool) {
        finished = talk.unanswered == 0
        calls = calling && onFinish == nil
        if calls, store.showsSettings { store.showsSettings = false } else { dismiss() }
        onFinish?(calling)
    }
}

private struct IntroductionConsent: View {
    let again: Bool
    let show: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                BubbleText(text: again ? "通話のAIに渡すものが増えたよ。もう一度見てくれる？" : "先に、AIの使い方を見てくれる？")
                OwlAvatar(size: 120)
                Button(action: show) {
                    ReplyLabel("AIの利用を確認", symbol: "lock.shield")
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("introduction-consent")
            }
            .padding(20)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
    }
}
