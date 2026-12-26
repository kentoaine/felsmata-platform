import SwiftUI
import UniformTypeIdentifiers

/// 渡して、相手が来るのを待つ画面。Mac で貼ると、ここが会話の画面に変わる。
struct AgentHandoffView: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var copied = false
    let talk: IntroductionTalk
    let progress: IntroductionProgress

    private var entry: AgentEntry { progress.entry }
    private var text: String { AgentHandoff.text(for: entry, link: progress.link) }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let expired = progress.link.map { $0.expiresAt <= context.date } ?? false
            ScrollView {
                VStack(spacing: 20) {
                    BubbleText(text: expired ? "時間が過ぎたみたい。もう一度つくる？" : line)
                        .multilineTextAlignment(.center)
                    pair
                    if expired {
                        PrimaryButton("つくり直す", symbol: "arrow.clockwise") { Task { await talk.renewLink() } }
                            .accessibilityIdentifier("introduction-renew")
                    } else {
                        handoff
                        if let link = progress.link { remaining(until: link.expiresAt, at: context.date) }
                    }
                    if let trouble = talk.trouble { TalkTrouble(trouble: trouble) { Task { await talk.refresh() } } }
                }
                .padding(20)
                .frame(maxWidth: .infinity)
            }
        }
        .screenBackground()
    }

    private var line: String {
        switch (entry.place, copied) {
        case (.terminal, false): "これを Mac のターミナルに貼ってね"
        case (.terminal, true): "貼ってくれたら、ここで話しはじめるよ"
        case (.chat, false): "これを \(entry.title) に貼ってね"
        case (.chat, true): "貼ってくれたら、ここで話しはじめるよ"
        case (.page, false): "Claude につないで、コピーした文を貼ってね"
        case (.page, true): "貼ってくれたら、ここで話しはじめるよ"
        }
    }

    private var pair: some View {
        HStack(spacing: 16) {
            OwlAvatar(face: copied ? "face_smile" : "face_neutral", size: 104)
            Image(systemName: "ellipsis")
                .font(.title.bold())
                .foregroundStyle(Theme.spectrum)
                .symbolEffect(.variableColor.iterative, isActive: copied && !reduceMotion)
                .accessibilityHidden(true)
            VStack(spacing: 4) {
                AgentAvatar(kind: entry.client, size: 88)
                Text(verbatim: entry.title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text2)
            }
        }
    }

    @ViewBuilder private var handoff: some View {
        let page = entry.place == .page ? progress.link.flatMap(AgentHandoff.connectorPage) : nil
        PrimaryButton(copied ? "コピーしました" : page == nil ? "コピー" : "コピーして Claude を開く", symbol: copied ? "checkmark" : "doc.on.doc") {
            copy()
            if let page { openURL(page) }
        }
        .accessibilityIdentifier("introduction-copy")
        ShareLink(item: text) { Label("送る", systemImage: "square.and.arrow.up").frame(minHeight: 44) }
            .font(.subheadline.weight(.semibold))
            .accessibilityIdentifier("introduction-share")
        if entry.place == .terminal {
            Label("確認が出たら Enter", systemImage: "return").font(.footnote).foregroundStyle(Theme.text2)
        }
        DisclosureGroup("コピーする文") {
            Text(verbatim: text.replacing(/fma_[A-Za-z0-9_-]+/, with: "…"))
                .font(.footnote.monospaced())
                .foregroundStyle(Theme.text2)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.footnote)
    }

    private func remaining(until end: Date, at now: Date) -> some View {
        Label("あと\(max(1, Int((end.timeIntervalSince(now) / 60).rounded(.up))))分", systemImage: "timer")
            .font(.footnote).monospacedDigit().foregroundStyle(Theme.text2)
    }

    /// Mac にもそのまま貼れるように、ほかの端末との共有は切らない。鍵の期限で消す。
    private func copy() {
        UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: text]],
                                      options: [.expirationDate: progress.link?.expiresAt ?? .now.addingTimeInterval(900)])
        copied = true
    }
}
