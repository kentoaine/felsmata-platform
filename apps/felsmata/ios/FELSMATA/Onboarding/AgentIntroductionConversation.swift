import Combine
import SwiftUI

struct AgentIntroductionConversation: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AccessibilityFocusState private var focused: String?
    @State private var copied = false
    let session: AgentIntroductionSession
    let connection: McpConnection
    let exchange: AgentIntroduction
    let confirmingEnd: Bool
    let onAnswer: (AgentIntroduction.Item, Bool) -> Void
    let onCheck: () -> Void
    let onFinish: () -> Void

    private var turn: String { exchange.current?.topic ?? exchange.phase.rawValue }
    private var pollID: UUID? { scenePhase == .active && exchange.awaitsReply && !confirmingEnd ? exchange.id : nil }

    var body: some View {
        TimelineView(.explicit([Date.now, exchange.expiresAt])) { context in
            ScrollView {
                VStack(spacing: 20) {
                    if context.date >= exchange.expiresAt {
                        Text("確認の期限になりました。").font(.headline)
                        PrimaryButton("最新の状態を確認", symbol: "arrow.clockwise", action: onCheck)
                            .dimmedWhenDisabled(session.busy)
                    } else {
                        participants
                        switch exchange.phase {
                        case .waiting: waiting
                        case .opened: opened
                        case .ready:
                            if let item = exchange.current { candidate(item) }
                        case .done: results
                        }
                        if session.refreshFailed {
                            Text("反映した内容を読み込めませんでした。回答のやり直しは不要です。")
                                .foregroundStyle(Theme.text2)
                            Button("最新の状態を確認", action: onCheck)
                                .frame(minHeight: 44).disabled(session.busy)
                        }
                        if exchange.phase != .done { deadline }
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity)
            }
            .id(turn)
            .transition(.opacity)
        }
        .screenBackground()
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: turn)
        .onChange(of: turn, initial: true) { focused = turn }
        .task(id: pollID) {
            guard let pollID else { return }
            let updates = Timer.publish(every: 4, on: .main, in: .common).autoconnect()
            for await _ in updates.values {
                guard !Task.isCancelled, scenePhase == .active,
                      case .conversation(_, let current) = session.screen,
                      current.id == pollID, current.awaitsReply else { return }
                if !session.busy { onCheck() }
            }
        }
    }

    private var participants: some View {
        VStack(spacing: 12) {
            if exchange.awaitsReply {
                BubbleText(text: AgentPrompts.introductionQuestion)
                    .multilineTextAlignment(.center)
                    .accessibilityLabel("FELSMATAからの質問。\(AgentPrompts.introductionQuestion)")
            }
            HStack(spacing: 16) {
                Image(exchange.phase == .done ? "face_happy" : exchange.phase == .opened ? "face_think" : "face_neutral")
                    .resizable().scaledToFit().padding(8)
                    .frame(width: 92, height: 92)
                    .overlay(Circle().stroke(Theme.spectrum, lineWidth: 2))
                Image(systemName: exchange.phase == .waiting ? "arrow.right" : exchange.phase == .opened ? "checkmark" : "arrow.left")
                    .foregroundStyle(Theme.text2)
                Image(systemName: "laptopcomputer")
                    .font(.system(size: 32, weight: .medium))
                    .foregroundStyle(Theme.action)
                    .frame(width: 92, height: 92)
                    .background(Theme.surface, in: Circle())
                    .overlay(Circle().stroke(Theme.line))
            }
            .accessibilityHidden(true)
            Text(verbatim: "FELSMATA と \(connection.clientName)")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
        }
    }

    private var waiting: some View {
        VStack(spacing: 12) {
            Text("PCのAIが質問を読むのを待っています")
                .font(.title3.bold())
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focused, equals: turn)
            if exchange.speechEnabled {
                IntroListenButton(introductionID: exchange.id, topic: nil)
            }
            Text("PCで \(connection.clientName) を開き、MCPの「start_planning」を一度選んでください。")
                .fixedSize(horizontal: false, vertical: true)
            Text("見つからないときは、代わりに次の依頼文を貼ってください。")
                .font(.subheadline).foregroundStyle(Theme.text2)
            AgentCopyButton(title: "依頼文をコピー", text: AgentPrompts.introduction, copied: copied, lifetime: 900) {
                copied = true
            }
            .accessibilityIdentifier("introduction-copy")
            DisclosureGroup("依頼文を見る") {
                Text(verbatim: AgentPrompts.introduction)
                    .textSelection(.enabled)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.leading)
                    .padding(.top, 8)
            }
            .font(.subheadline)
            .frame(minHeight: 44)
        }
        .multilineTextAlignment(.center)
        .padding(16)
        .card()
    }

    private var opened: some View {
        VStack(spacing: 12) {
            Text("\(connection.clientName) が質問を読みました")
                .font(.title3.bold())
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focused, equals: turn)
            Text("返事を待っています。候補が届かないときは、PCのAIに返事があるか確認してください。")
                .foregroundStyle(Theme.text2)
        }
        .multilineTextAlignment(.center)
        .padding(16)
        .card()
    }

    @ViewBuilder private func candidate(_ item: AgentIntroduction.Item) -> some View {
        if let previous = exchange.items.last(where: { $0.answer != .pending }) {
            Text(previous.result).font(.subheadline).foregroundStyle(Theme.text2)
        }
        VStack(alignment: .leading, spacing: 12) {
            let position = exchange.items.count - exchange.remaining + 1
            Text("\(item.kind == .task ? "タスク" : "記憶")　\(position) / \(exchange.items.count)")
                .font(.subheadline.weight(.semibold)).monospacedDigit().foregroundStyle(Theme.action)
                .accessibilityLabel("\(exchange.items.count)件中\(position)件目、\(item.kind == .task ? "タスク" : "記憶")")
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focused, equals: turn)
            Text(verbatim: item.text).font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
            if let due = item.dueOn {
                Label("締切 \(due)", systemImage: "calendar").monospacedDigit()
            }
            Text(item.basis == .userSaid ? "\(connection.clientName) から・あなたが話したこと" : "\(connection.clientName) の推測")
                .font(.subheadline).foregroundStyle(Theme.text2)
            if exchange.speechEnabled {
                IntroListenButton(introductionID: exchange.id, topic: item.topic)
                    .id(item.topic)
            }
            Divider()
            Text(item.kind == .task ? "タスクに追加して、計画に入れていい？" : "次の通話や作業の進め方に使うために、覚えておいていい？")
                .font(.body.weight(.medium))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .card()
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            PrimaryButton("そうです", symbol: "checkmark") { onAnswer(item, true) }
                .accessibilityHint(item.kind == .task ? "このタスクを追加します" : "この内容を記憶に残します")
                .accessibilityIdentifier("introduction-accept")
            Button { onAnswer(item, false) } label: { ReplyLabel("違います", symbol: "xmark") }
                .buttonStyle(.plain)
                .accessibilityHint("この候補を使いません")
                .accessibilityIdentifier("introduction-decline")
        }
        .dimmedWhenDisabled(session.busy)
        if session.operation == .answering { ProgressView("回答を確認中") }
    }

    private var results: some View {
        VStack(spacing: 16) {
            Text("確認が終わりました")
                .font(.title2.bold())
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focused, equals: turn)
            ForEach(exchange.items, id: \.topic) { item in
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: item.text).font(.headline)
                    Text(item.result).font(.subheadline).foregroundStyle(Theme.text2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
            PrimaryButton("完了", symbol: "checkmark", action: onFinish)
                .dimmedWhenDisabled(session.busy)
                .accessibilityIdentifier("introduction-finish")
        }
    }

    private var deadline: some View {
        VStack(spacing: 4) {
            Text(exchange.awaitsReply ? "受け取りは開始から15分間" : "回答は受け取りから24時間")
            Text("\(exchange.expiresAt.formatted(date: .abbreviated, time: .shortened)) まで")
                .monospacedDigit()
            Button("あとで続ける", action: onFinish)
                .frame(minHeight: 44)
                .disabled(session.operation == .answering || session.operation == .ending)
                .accessibilityHint("期限内に同じ接続を選ぶと再開できます")
        }
        .font(.subheadline)
        .foregroundStyle(Theme.text2)
    }
}

private extension AgentIntroduction.Item {
    var result: String {
        switch answer {
        case .accepted: kind == .task ? "タスクに追加しました" : "記憶に残しました"
        case .declined: "この候補は使いません"
        case .exists: "同じ内容があるため追加しませんでした"
        case .pending: "確認待ち"
        }
    }
}
