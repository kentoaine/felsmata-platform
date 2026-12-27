import SwiftUI
import UniformTypeIdentifiers

/// AI が下準備をした作業。開き直すと、その続きから始められる。
struct WorkSession: Codable, Equatable {
    let title: String
    let url: URL?
    let command: String?

    init?(title: String, url: String?, command: String?) {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = url.flatMap(Self.page), command = command.flatMap(Self.safeCommand)
        guard !title.isEmpty, url != nil || command != nil else { return nil }
        self.title = String(title.prefix(60))
        self.url = url
        self.command = command
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        guard let session = WorkSession(title: try fields.decode(String.self, forKey: .title),
                                        url: try fields.decodeIfPresent(String.self, forKey: .url),
                                        command: try fields.decodeIfPresent(String.self, forKey: .command)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "開き直せる作業ではない"))
        }
        self = session
    }

    private static func page(_ value: String) -> URL? {
        if let page = URL.secureWebPage(value) { return page }
        guard value.wholeMatch(of: /(?:claude:\/\/code|codex:\/\/threads)\/[A-Za-z0-9][A-Za-z0-9._-]*/) != nil else { return nil }
        return URL(string: value, encodingInvalidCharacters: false)
    }

    /// Mac のターミナルに貼るので、作業を開き直す形だけを通す。
    private static func safeCommand(_ value: String) -> String? {
        value.wholeMatch(of: /(?:(?:claude|grok) --resume|(?:codex|muse) resume) [A-Za-z0-9][A-Za-z0-9._-]*/) == nil ? nil : value
    }
}

struct WorkSessionActions: View {
    @Environment(\.openURL) private var openURL
    @State private var copied = false
    @State private var unopened = false
    let session: WorkSession

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: session.title).font(.headline)
            if let url = session.url {
                PrimaryButton("つづきを開く", symbol: "arrow.up.right.square") { openURL(url) { unopened = !$0 } }
                    .accessibilityIdentifier("preparation-open-session")
                if unopened { Text("このiPhoneでは開けませんでした。").font(.footnote).foregroundStyle(Theme.text2) }
            }
            if let command = session.command {
                Button {
                    UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: command]])
                    copied = true
                } label: {
                    ReplyLabel(copied ? "コピーしました" : "つづきのコマンドをコピー", symbol: copied ? "checkmark" : "doc.on.doc")
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("preparation-copy-session")
                Text(verbatim: command).font(.footnote.monospaced()).foregroundStyle(Theme.text2)
            }
        }
    }
}
