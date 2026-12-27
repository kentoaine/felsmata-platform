import SwiftUI
import UniformTypeIdentifiers

struct AgentHandoffView: View {
    @Environment(\.openURL) private var openURL
    let talk: IntroductionTalk
    let progress: IntroductionProgress

    private var completed: Int { progress.handoff.completed }
    private var connected: Bool { progress.link == nil && progress.handoff != .expired }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let expired = progress.handoff == .expired || (progress.link.map { $0.expiresAt <= context.date } ?? false)
            ScrollView {
                VStack(spacing: 20) {
                    pair
                    if expired {
                        BubbleText(text: "時間が過ぎたみたい。もう一度つくる？")
                            .multilineTextAlignment(.center)
                        PrimaryButton("つくり直す", symbol: "arrow.clockwise") { Task { await talk.renewLink() } }
                            .accessibilityIdentifier("introduction-renew")
                    } else {
                        let route = progress.entry.handoff(link: progress.link, state: progress.handoff)
                        steps(route)
                        if let link = progress.link { remaining(until: link.expiresAt, at: context.date) }
                        details(route)
                    }
                    if let trouble = talk.trouble { TalkTrouble(trouble: trouble) { Task { await talk.refresh() } } }
                }
                .padding(20)
                .frame(maxWidth: .infinity)
            }
        }
        .screenBackground()
    }

    private var pair: some View {
        HStack(spacing: 16) {
            OwlAvatar(face: completed > 0 ? "face_smile" : "face_neutral", size: 104)
            Image(systemName: connected ? "link" : "ellipsis")
                .font(.title.bold())
                .foregroundStyle(Theme.action)
                .accessibilityHidden(true)
            VStack(spacing: 4) {
                AgentAvatar(kind: progress.entry, size: 88)
                Text(verbatim: progress.entry.name).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text2)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(progress.entry.name)、\(connected ? "接続済み" : "接続待ち")")
    }

    private func steps(_ route: AgentHandoff) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if completed == 0 {
                PrimaryButton(route.steps[0], symbol: "1.circle.fill") { copy(route) }
                    .accessibilityLabel("手順1、\(route.steps[0])")
                    .accessibilityValue("いまの手順")
                    .accessibilityIdentifier("introduction-copy")
            } else {
                let first = progress.handoff == .openFailed ? "コピーしました" : route.steps[0]
                let reopens = route.url != nil && progress.handoff != .connected
                Button { copy(route) } label: {
                    HStack {
                        step(0, title: first)
                        Spacer(minLength: 8)
                        Image(systemName: reopens ? "arrow.up.right.square" : "doc.on.doc").foregroundStyle(Theme.action)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("手順1、\(first)")
                .accessibilityValue("完了")
                .accessibilityHint("もう一度\(reopens ? route.steps[0] : "コピー")")
                .accessibilityIdentifier("introduction-copy")
            }
            ForEach(route.steps.indices.dropFirst(), id: \.self) { index in
                step(index, title: route.steps[index])
            }
            if route.place == .terminal {
                Text("同じ Apple ID の Mac にそのまま貼れます")
                    .font(.footnote).foregroundStyle(Theme.text2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .card()
    }

    private func step(_ index: Int, title: String) -> some View {
        let done = index < completed
        let current = index == completed
        return HStack(spacing: 12) {
            Image(systemName: done ? "checkmark.circle.fill" : "\(index + 1).circle\(current ? ".fill" : "")")
                .font(.title2).foregroundStyle(current || done ? Theme.action : Theme.text2)
                .accessibilityHidden(true)
            Text(verbatim: title)
                .font(current ? .headline : .subheadline)
                .foregroundStyle(current ? Color.primary : Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("手順\(index + 1)、\(title)")
        .accessibilityValue(done ? "完了" : current ? "いまの手順" : "")
    }

    @ViewBuilder private func details(_ route: AgentHandoff) -> some View {
        ShareLink(item: route.text) { Label("送る", systemImage: "square.and.arrow.up").frame(minHeight: 44) }
            .font(.subheadline.weight(.semibold))
            .accessibilityIdentifier("introduction-share")
        DisclosureGroup("コピーする文") {
            Text(verbatim: route.preview)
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
    private func copy(_ route: AgentHandoff) {
        UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: route.text]],
                                      options: [.expirationDate: progress.link?.expiresAt ?? .now.addingTimeInterval(900)])
        guard progress.handoff != .connected else { return }
        talk.copied(for: progress.introduction)
        if let url = route.url {
            openURL(url) { opened in
                if !opened { talk.copied(for: progress.introduction, openFailed: true) }
            }
        }
    }
}
