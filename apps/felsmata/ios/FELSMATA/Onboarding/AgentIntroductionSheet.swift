import SwiftUI

struct AgentIntroductionSheet: View {
    @Environment(Store.self) private var store
    var onFinish: (() -> Void)?

    var body: some View {
        IntroductionContent(store: store, onFinish: onFinish)
            .id(ObjectIdentifier(store))
            .id(store.profile?.userId)
    }
}

private struct IntroductionContent: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var session: AgentIntroductionSession
    @State private var confirmsEnd = false
    @State private var showsConsent = false
    @State private var action: Task<Void, Never>?
    let onFinish: (() -> Void)?

    init(store: Store, onFinish: (() -> Void)?) {
        _session = State(initialValue: AgentIntroductionSession(store: store))
        self.onFinish = onFinish
    }

    private var agents: AgentConnections { store.agentConnections }
    private var active: Bool { scenePhase == .active && session.allowed }
    private var saving: Bool { session.operation == .answering || session.operation == .ending }

    var body: some View {
        NavigationStack {
            Group {
                if !session.isOwner {
                    problem(.signedOut, canRetry: false)
                } else if !session.allowed {
                    consent
                } else {
                    content
                }
            }
            .navigationTitle("AIと始める")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(isPresented: $showsConsent) { AIConsentSettings() }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("閉じる") { dismiss() }.disabled(saving)
                }
                if case .conversation(_, let exchange) = session.screen, !exchange.firstFinished, session.allowed {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("確認を終了", systemImage: "phone.down") { confirmsEnd = true }
                            .disabled(session.busy)
                            .accessibilityIdentifier("introduction-end")
                    }
                }
            }
            .confirmationDialog("今回の確認を終了しますか？", isPresented: $confirmsEnd, titleVisibility: .visible) {
                Button("確認を終了", role: .destructive) { action = Task { await session.end() } }
                Button("戻る", role: .cancel) {}
            } message: {
                Text("未回答の候補は取り消します。反映したタスクや記憶と、AIの接続は残ります。")
            }
        }
        .interactiveDismissDisabled(saving)
        // 離脱中は透明にして隠す。privacySensitive は離脱のたびに中身を作り直すので、NavigationStack に掛けると落ちる。
        .opacity(scenePhase == .active ? 1 : 0)
        .task(id: active) {
            if active { await session.resume() }
        }
        .onChange(of: active) { if !active { pause() } }
        .onChange(of: agents.busy) { session.validateAccess() }
        .onChange(of: agents.connections) { session.validateAccess() }
        .onDisappear { pause() }
    }

    @ViewBuilder private var content: some View {
        switch session.screen {
        case .choosing:
            chooser
        case .conversation(let connection, let exchange):
            AgentIntroductionConversation(
                session: session, connection: connection, exchange: exchange, confirmingEnd: confirmsEnd,
                onAnswer: { item, accept in action = Task { await session.answer(item, accept: accept) } },
                onCheck: { action = Task { await session.check() } },
                onFinish: finish
            )
        case .paused:
            ProgressView("確認を再開しています")
        case .problem(let reason, let link):
            problem(reason, canRetry: link != nil)
        case .ended:
            VStack(spacing: 16) {
                Image("face_neutral").resizable().scaledToFit().frame(height: 120).accessibilityHidden(true)
                Text("今回の確認を終了しました").font(.headline)
                Text("反映したタスクや記憶は残ります。").foregroundStyle(Theme.text2)
                PrimaryButton("完了", symbol: "checkmark", action: finish)
            }
            .padding(20)
        }
    }

    private var consent: some View {
        ScrollView {
            VStack(spacing: 20) {
                BubbleText(text: "いつものAIに、いまの仕事を聞いてみようか？")
                Image("face_neutral")
                    .resizable().scaledToFit().frame(height: 132).accessibilityHidden(true)
                Text("追加のAIへの送信はオフです")
                    .font(.title2.bold()).accessibilityAddTraits(.isHeader)
                Text("初回確認には「AI の利用」への同意と、PCのAIへの接続許可が必要です。まず、送信先と使い方を確認してください。")
                    .foregroundStyle(Theme.text2).multilineTextAlignment(.center)
                PrimaryButton("AIの利用を確認", symbol: "lock.shield") { showsConsent = true }
                    .accessibilityIdentifier("introduction-consent")
                Button("今はしない") { dismiss() }.frame(minHeight: 44)
            }
            .padding(20)
        }
        .screenBackground()
    }

    private var chooser: some View {
        SettingsPage(title: "AIと始める") {
            if let server = agents.server {
                if !session.choices.isEmpty {
                    connections
                } else if agents.connections.isEmpty || !agents.busy || agents.pairing != .idle {
                    if !agents.connections.isEmpty {
                        Text(agents.connections.contains { $0.canPrepare == true }
                             ? "この接続では初回確認を利用できません。別のAIをつなぐか、AIの返事を貼ってください。"
                             : "PCのAIで schedule と context の両方を許可してつなぎ直してください。")
                            .font(.subheadline).foregroundStyle(Theme.text2)
                            .listRowBackground(Theme.surface2)
                    }
                    AgentConnectionSetup(server: server)
                } else {
                    ProgressView("接続を確認中").listRowBackground(Theme.surface2)
                }
            } else if agents.busy {
                ProgressView("接続先を確認中").listRowBackground(Theme.surface2)
            } else {
                Section {
                    Text("接続先を確認できませんでした。")
                    reloadButton
                }
                .listRowBackground(Theme.surface2)
            }
            Section {
                NavigationLink {
                    AIConsentSettings()
                } label: {
                    SettingsLabel("AI の利用", symbol: "lock.shield", tint: Theme.fill, value: "追加送信に同意済み")
                }
                .accessibilityIdentifier("introduction-consent")
                if !session.choices.isEmpty {
                    DisclosureGroup("MCPで許可したこと") {
                        Text(AgentPrompts.sharing).font(.subheadline).foregroundStyle(Theme.text2)
                    }
                    .frame(minHeight: 44)
                }
            }
            .listRowBackground(Theme.surface2)
        }
        .refreshable { await session.chooseAgain() }
    }

    private var connections: some View {
        Section {
            ForEach(session.choices) { connection in
                Button {
                    action = Task { await session.start(connection.id) }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "laptopcomputer").foregroundStyle(Theme.action).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: connection.clientName).font(.headline)
                            Text(verbatim: connection.redirectHost).font(.subheadline).foregroundStyle(Theme.text2)
                            Text("接続日 \(connection.createdAt.formatted(date: .abbreviated, time: .shortened))")
                                .font(.footnote).monospacedDigit().foregroundStyle(Theme.text2)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").foregroundStyle(Theme.text2).accessibilityHidden(true)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .dimmedWhenDisabled(session.busy)
                .accessibilityHint("このAIに質問を用意します。途中の確認があれば再開します。")
                .accessibilityIdentifier("introduction-connection")
            }
            if session.busy { ProgressView("質問を準備中") } else { reloadButton }
        } header: {
            Text("PCのAIを選ぶ").font(.headline)
        } footer: {
            Text("schedule と context を許可した接続です。同じAIを選ぶと期限内の確認を再開できます。AIは自動で起動しません。")
        }
        .listRowBackground(Theme.surface2)
    }

    private var reloadButton: some View {
        Button {
            action = Task { await session.chooseAgain() }
        } label: {
            Label("接続を更新", systemImage: "arrow.clockwise").frame(minHeight: 44)
        }
        .dimmedWhenDisabled(agents.busy || session.busy)
    }

    private func problem(_ reason: AgentIntroductionSession.Problem, canRetry: Bool) -> some View {
        ScrollView {
            VStack(spacing: 16) {
                Image("face_think")
                    .resizable().scaledToFit().frame(height: 120).accessibilityHidden(true)
                Text(reason.message).font(.headline).multilineTextAlignment(.center)
                if canRetry {
                    PrimaryButton("最新の状態を確認", symbol: "arrow.clockwise") {
                        action = Task { await session.check() }
                    }
                    .dimmedWhenDisabled(session.busy)
                }
                if reason != .signedOut {
                    Button("接続を選び直す") { action = Task { await session.chooseAgain() } }
                        .frame(minHeight: 44).disabled(session.busy)
                }
            }
            .padding(20)
        }
        .screenBackground()
    }

    private func pause() {
        action?.cancel()
        session.pause()
    }

    private func finish() {
        dismiss()
        onFinish?()
    }
}

private extension AgentIntroductionSession.Problem {
    var message: String {
        switch self {
        case .signedOut: "サインインを確認してから、もう一度開いてください。"
        case .permission: "この接続は使えません。AIの利用とPC側の許可を確認してください。"
        case .expired: "期限が切れたか、接続や同意が変わりました。反映した内容は残ります。"
        case .changed: "確認内容が変わりました。最新の回答を確認してください。"
        case .interrupted: "通信が途切れました。同じ接続で期限内の確認を再開できます。"
        case .invalidResponse: "返事を確認できませんでした。もう一度読み込んでください。"
        }
    }
}
