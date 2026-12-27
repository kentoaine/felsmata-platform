import AVKit
import SwiftUI

/// いつもの AI を選ぶ画面。
struct AgentChooser: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let talk: IntroductionTalk

    private var connecting: AgentKind? {
        if case .connecting(let entry) = talk.stage { entry } else { nil }
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                BubbleText(text: "いつものAIに、あなたのこと聞いていい？").multilineTextAlignment(.center)
                OwlAvatar(face: "face_smile", size: 104)
                GuideLink()
                if let trouble = talk.trouble { TalkTrouble(trouble: trouble) }
                let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: typeSize.isAccessibilitySize ? 1 : 2)
                if !talk.connections.isEmpty {
                    heading("つながっている")
                    LazyVGrid(columns: columns, spacing: 12) {
                        ForEach(talk.connections) { connection in
                            tile(AgentKind(connection: connection), title: connection.clientName, symbol: "link") {
                                await talk.ask(connection)
                            }
                            .accessibilityIdentifier("introduction-connection")
                        }
                    }
                }
                heading("アプリでつなぐ")
                LazyVGrid(columns: columns, spacing: 12) {
                    ForEach(AgentKind.apps) { entry in option(entry, symbol: "iphone") }
                }
                heading("Mac でつなぐ")
                LazyVGrid(columns: columns, spacing: 12) {
                    ForEach(AgentKind.terminals) { entry in option(entry, symbol: "laptopcomputer") }
                }
                Divider()
                option(.other, symbol: "bubble.left")
                NavigationLink { BrowserConnectView() } label: {
                    Label("ブラウザでつなぐ", systemImage: "globe").frame(minHeight: 44)
                }
                .accessibilityIdentifier("introduction-browser")
                Text("各名称は各社の商標です。提携や承認を示すものではありません。")
                    .font(.caption2).foregroundStyle(Theme.text3).multilineTextAlignment(.center)
            }
            .font(.subheadline)
            .padding(20)
        }
        .screenBackground()
    }

    private func heading(_ title: String) -> some View {
        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }

    private func option(_ entry: AgentKind, symbol: String) -> some View {
        tile(entry, title: entry.title, symbol: symbol, busy: connecting == entry) {
            await talk.connect(entry)
        }
        .accessibilityIdentifier("introduction-entry-\(entry.rawValue)")
    }

    private func tile(_ kind: AgentKind, title: String, symbol: String, busy: Bool = false,
                      action: @escaping () async -> Void) -> some View {
        Button { Task { await action() } } label: {
            VStack(spacing: 8) {
                AgentAvatar(kind: kind, size: 56)
                    .overlay { if busy { ProgressView() } }
                Label { Text(verbatim: title) } icon: { Image(systemName: symbol).foregroundStyle(Theme.text2) }
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(2).minimumScaleFactor(0.8)
            }
            .padding(12)
            .frame(maxWidth: .infinity, minHeight: 112)
            .card()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .dimmedWhenDisabled(connecting != nil)
    }
}

/// つなぎ方の短い動画。アプリに入っているときだけ入口を出す。
private struct GuideLink: View {
    var body: some View {
        if let video = Bundle.main.url(forResource: "connect-guide", withExtension: "mp4") {
            NavigationLink { GuideVideo(player: AVPlayer(url: video)) } label: {
                Label("つなぎ方を見る", systemImage: "play.circle.fill").frame(minHeight: 44)
            }
            .accessibilityIdentifier("introduction-guide")
        }
    }
}

private struct GuideVideo: View {
    @State var player: AVPlayer

    var body: some View {
        VideoPlayer(player: player)
            .screenBackground()
            .navigationTitle("つなぎ方")
            .onAppear { player.play() }
            .onDisappear { player.pause() }
    }
}
