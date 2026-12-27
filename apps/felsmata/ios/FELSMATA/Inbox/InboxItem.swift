import Foundation

struct InboxItem: Identifiable, Equatable {
    let id: UUID
    var title: String
    var symbol: String
    var origin: InboxOrigin?
    var project: String?
    var dueAt: Date?
}

struct InboxOrigin: Equatable {
    let symbol: String
    let kindName: String
    let label: String
    let excerpt: String?
    let link: URL?

    init?(_ origin: TaskDTO.Origin?) {
        guard let origin, let kind = origin.kind,
              let label = origin.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty else { return nil }
        (symbol, kindName) = switch kind {
        case "mail": ("envelope", "メール")
        case "chat": ("bubble.left", "チャット")
        case "calendar": ("calendar", "予定")
        case "document": ("doc.text", "文書")
        default: ("link", "その他")
        }
        self.label = label
        let text = origin.excerpt?.trimmingCharacters(in: .whitespacesAndNewlines)
        excerpt = text?.isEmpty == false ? text : nil
        link = origin.url.flatMap(URL.secureWebPage)
    }
}

extension URL {
    /// 開いてよい外部のページだけを通す。
    static func secureWebPage(_ value: String) -> URL? {
        guard let url = URL(string: value, encodingInvalidCharacters: false),
              url.scheme?.lowercased() == "https", let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, let decoded = value.removingPercentEncoding,
              decoded.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        return url
    }
}
