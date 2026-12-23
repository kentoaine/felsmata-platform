import SwiftUI
import UniformTypeIdentifiers

/// 普段の AI とつなぐ2つの手順。設定とはじめての設定で同じ物を出す。
struct AgentSetup: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var copiedCode = false

    private var agents: AgentConnections { store.agentConnections }
    private var request: String? { AgentPrompts.connect(agents.serverURL) }

    var body: some View {
        Group {
            VStack(alignment: .leading, spacing: 8) {
                step(1, "普段の AI に依頼文を送る")
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 24))
                layout {
                    CopyButton(title: "依頼文をコピー", text: request)
                    ShareLink(item: request ?? "") {
                        Label("共有", systemImage: "square.and.arrow.up").frame(minHeight: 44)
                    }
                    .buttonStyle(.borderless)
                    .dimmedWhenDisabled(request == nil)
                }
                if let request {
                    DisclosureGroup("依頼文を見る") {
                        Text(verbatim: request).foregroundStyle(Theme.text2).textSelection(.enabled)
                    }
                    .font(.footnote)
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                step(2, "認可画面で確認コードを入力して許可")
                pairingRow
            }
        }
        .onChange(of: agents.pairing) { _, _ in copiedCode = false }
    }

    private func step(_ number: Int, _ title: String) -> some View {
        Label {
            Text(title).font(.headline)
        } icon: {
            Image(systemName: "\(number).circle.fill").foregroundStyle(Theme.lavender)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("手順\(number)、\(title)")
    }

    @ViewBuilder private var pairingRow: some View {
        switch agents.pairing {
        case .available(let offer):
            Button {
                agents.expirePairing(at: .now)
                guard case .available(let valid) = agents.pairing else { return }
                UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: valid.code]],
                                              options: [.localOnly: true, .expirationDate: valid.expiresAt])
                copiedCode = true
            } label: {
                HStack(spacing: 12) {
                    Text(verbatim: offer.code)
                        .font(.title.bold().monospaced())
                        .lineLimit(1).minimumScaleFactor(0.5)
                    Image(systemName: copiedCode ? "checkmark" : "doc.on.doc")
                }
                .frame(minHeight: 44)
            }
            .buttonStyle(.borderless)
            .dimmedWhenDisabled(request == nil)
            .accessibilityLabel(copiedCode ? "確認コードをコピーしました" : "確認コードをコピー")
            .accessibilityValue(offer.code.map(String.init).joined(separator: " "))
            Text("\(offer.expiresAt.formatted(date: .omitted, time: .shortened)) まで・1回限り")
                .monospacedDigit().font(.footnote).foregroundStyle(Theme.text2)
        case .idle, .issuing:
            if !agents.loadFailed { ProgressView("読み込んでいます") }
        case .expired, .failed:
            Text(agents.pairing == .expired ? "期限が切れました" : "確認コードを出せませんでした")
                .font(.footnote).foregroundStyle(Theme.text2)
            AgentPairingButton(title: "確認コードを出し直す")
        }
    }
}

struct AgentPairingButton: View {
    @Environment(Store.self) private var store
    let title: String

    var body: some View {
        let agents = store.agentConnections
        Button {
            Task { await agents.startPairing() }
        } label: {
            Label(title, systemImage: "key").frame(minHeight: 44)
        }
        .buttonStyle(.borderless)
        .dimmedWhenDisabled(agents.busy || agents.serverURL.isEmpty)
    }
}

struct CopyButton: View {
    @State private var copied = false
    let title: String
    let text: String?

    var body: some View {
        Button {
            guard let text else { return }
            UIPasteboard.general.string = text
            copied = true
        } label: {
            Label(copied ? "コピーしました" : title, systemImage: copied ? "checkmark" : "doc.on.doc").frame(minHeight: 44)
        }
        .buttonStyle(.borderless)
        .dimmedWhenDisabled(text == nil)
        .task(id: copied) {
            guard copied, (try? await Task.sleep(for: .seconds(3))) != nil else { return }
            copied = false
        }
    }
}
