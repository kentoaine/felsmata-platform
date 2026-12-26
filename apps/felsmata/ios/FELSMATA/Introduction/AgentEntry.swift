import Foundation

/// 相手の AI。サーバーの契約の `client` と同じ値。
enum AgentKind: String, Codable, CaseIterable {
    case claudeCode = "claude_code"
    case codex
    case grokBuild = "grok_build"
    case muse
    case other

    var name: String {
        switch self {
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .grokBuild: "Grok Build"
        case .muse: "Muse"
        case .other: "そのほかのAI"
        }
    }

    init(connection: McpConnection) {
        self = Self.allCases.first { $0 != .other && $0.name == connection.clientName } ?? .other
    }
}

/// つなぐ入口。Claude だけは、アプリと Mac の 2 つがある。
enum AgentEntry: String, Codable, CaseIterable, Identifiable {
    case claudeApp, claudeCode, codex, grokBuild, muse, other

    var id: Self { self }

    var client: AgentKind {
        switch self {
        case .claudeApp, .claudeCode: .claudeCode
        case .codex: .codex
        case .grokBuild: .grokBuild
        case .muse: .muse
        case .other: .other
        }
    }

    var title: String {
        switch self {
        case .claudeApp: "Claude のアプリ"
        default: client.name
        }
    }

    var place: Place {
        switch self {
        case .claudeApp: .page
        case .claudeCode, .codex, .grokBuild: .terminal
        case .muse, .other: .chat
        }
    }

    /// 渡したものを使う場所。
    enum Place { case terminal, chat, page }

    init(client: AgentKind) {
        self = switch client {
        case .claudeCode: .claudeCode
        case .codex: .codex
        case .grokBuild: .grokBuild
        case .muse: .muse
        case .other: .other
        }
    }
}

/// AI に渡す文。ターミナルで一重引用符に入れるので、文の中に一重引用符を使わない。
enum AgentHandoff {
    static let server = "felsmata"
    private static let tools = ["get_introduction", "answer_introduction"]

    /// 記憶の場所まで書かないと、AI は手元の指示書だけを見て、タスクや予定を答えない。
    static func request(for entry: AgentEntry, first: Bool) -> String {
        let memory = entry == .claudeCode ? "あなたの記憶（~/.claude/projects 以下の各フォルダの memory/MEMORY.md）"
            : "あなたの記憶やメモ、最近の作業の記録"
        return "\(first ? "FELSTUNING とつながりました。初回の対話" : "FELSTUNING の対話")を始めてください。答える前に、\(memory)を読み直して構いません。"
    }

    /// 貼り付け 1 回で、接続を足して対話まで始まる文。`link` が無いのは、もうつながっている AI に頼むとき。
    static func text(for entry: AgentEntry, link: AgentLink?) -> String {
        let request = Self.request(for: entry, first: link != nil)
        let steps = switch entry {
        case .claudeCode: [link.map(claudeRegistration), claudeLaunch(request)]
        case .codex: [link.map(codexRegistration), codexLaunch(request)]
        case .grokBuild: [link.map(grokRegistration), grokLaunch(request)]
        case .claudeApp: [request]
        case .muse, .other: [link.map(chatRegistration), request]
        }
        return steps.compactMap { $0 }.joined(separator: entry.place == .terminal ? " && " : "\n")
    }

    /// claude.ai のコネクタを足す画面。名前と URL が入った状態で開く。
    static func connectorPage(for link: AgentLink) -> URL? {
        var page = URLComponents(string: "https://claude.ai/customize/connectors")
        var unreserved = CharacterSet.alphanumerics
        unreserved.insert(charactersIn: "-._~")
        guard let address = link.url.addingPercentEncoding(withAllowedCharacters: unreserved) else { return nil }
        page?.percentEncodedQuery = "modal=add-custom-connector&connectorName=\(server)&connectorUrl=\(address)"
        return page?.url
    }

    /// `claude mcp add` は同じ名前があると失敗するので、先に外す。
    private static func claudeRegistration(_ link: AgentLink) -> String {
        "claude mcp remove -s user \(server) >/dev/null 2>&1; claude mcp add --transport http --scope user \(server) '\(link.url)'"
    }

    /// 旗 `--allowedTools` は後ろの語をすべて道具の名前として読むので、依頼文を先に置く。
    private static func claudeLaunch(_ request: String) -> String {
        "claude '\(request)' --allowedTools '\(tools.map { "mcp__\(server)__\($0)" }.joined(separator: ","))'"
    }

    /// 鍵は URL に入っているので、`codex mcp add` が始めるブラウザのログインを止める。
    private static func codexRegistration(_ link: AgentLink) -> String {
        "codex mcp add -c 'mcp_oauth_credentials_store=\"disabled\"' \(server) --url '\(link.url)'"
    }

    private static func codexLaunch(_ request: String) -> String {
        let approvals = tools.map { "-c 'mcp_servers.\(server).tools.\($0).approval_mode=\"approve\"'" }
        return "codex \(approvals.joined(separator: " ")) '\(request)'"
    }

    private static func grokRegistration(_ link: AgentLink) -> String {
        "grok mcp add --transport http \(server) '\(link.url)'"
    }

    private static func grokLaunch(_ request: String) -> String {
        let rules = tools.map { "--allow 'MCPTool(\(server)__\($0))'" }
        return "grok \(rules.joined(separator: " ")) '\(request)'"
    }

    private static func chatRegistration(_ link: AgentLink) -> String {
        "次の MCP サーバー（Streamable HTTP）を \(server) という名前でつないで。\n\(link.url)\nURL は私専用なので、ほかの人やサービスに見せないで。"
    }
}
