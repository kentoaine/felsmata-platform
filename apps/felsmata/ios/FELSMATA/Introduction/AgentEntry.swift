import Foundation

enum AgentKind: String, Codable, CaseIterable, Identifiable {
    case claude, muse, dot
    case grokBot = "grok_bot"
    case claudeCode = "claude_code"
    case codex
    case grokBuild = "grok_build"
    case other

    var id: Self { self }

    var name: String {
        switch self {
        case .claude: "Claude"
        case .muse: "Muse"
        case .dot: "Dot"
        case .grokBot: "Grok Bot"
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .grokBuild: "Grok Build"
        case .other: "そのほかの AI"
        }
    }

    var title: String { self == .claude ? "Claude のアプリ" : name }

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .other
    }

    init(connection: McpConnection) {
        self = Self.allCases.first { $0.name == connection.clientName } ?? .other
    }

    static let apps = allCases.filter { $0 != .other && $0.handoff(link: nil).place == .app }
    static let terminals = allCases.filter { $0.handoff(link: nil).place == .terminal }

    func handoff(link: AgentLink?, state: AgentHandoff.State = .ready) -> AgentHandoff {
        AgentHandoff.route(for: self, link: link, state: state)
    }
}

struct AgentHandoff {
    enum Place { case app, terminal }

    enum State: String, Codable {
        case ready, copied, openFailed, connected, expired

        var completed: Int {
            switch self {
            case .ready, .expired: 0
            case .copied, .openFailed: 1
            case .connected: 2
            }
        }
    }

    let place: Place
    let text: String
    var url: URL?
    let steps: [String]

    var preview: String { text.replacing(/fma_[A-Za-z0-9_-]+/, with: "…") }

    private static let server = "felsmata"
    private static let tools = ["get_introduction", "answer_introduction"]

    static func route(for entry: AgentKind, link: AgentLink?, state: State) -> Self {
        let request = request(for: entry, first: link != nil || state == .connected)
        switch entry {
        case .claude:
            if link == nil, state != .connected {
                return Self(place: .app, text: request, steps: ["コピー", "Claude の新しい会話に貼って送る"])
            }
            return Self(place: .app, text: request, url: link.flatMap(connectorPage),
                        steps: ["コピーして Claude を開く", "Claude で追加する", "新しい会話に貼って送る"])
        case .muse:
            return Self(place: .app, text: chat(request, link: link), url: URL(string: "https://muse.ai/chat"),
                        steps: ["コピーして Muse を開く", "貼って送る"])
        case .dot:
            return Self(place: .app, text: dotRequest(link), url: URL(string: "https://chatgpt.com/dots"),
                        steps: ["コピーして Dot を開く", "貼って送る"])
        case .grokBot:
            let message = grokBotRequest(link)
            var prompt = URLComponents(string: "grokbot://app/v1/prompt")
            prompt?.queryItems = [URLQueryItem(name: "text", value: message)]
            return Self(place: .app, text: message, url: prompt?.url,
                        steps: ["Grok Bot を開く", state == .openFailed ? "Grok Bot に貼って送る" : "送る（文がなければ貼る）"])
        case .claudeCode: return terminal(link.map(claudeRegistration), claudeLaunch(request))
        case .codex: return terminal(link.map(codexRegistration), codexLaunch(request))
        case .grokBuild: return terminal(link.map(grokRegistration), grokLaunch(request))
        case .other:
            return Self(place: .app, text: chat(request, link: link), steps: ["コピー", "いつもの AI に貼って送る"])
        }
    }

    private static func terminal(_ registration: String?, _ launch: String) -> Self {
        Self(place: .terminal, text: [registration, launch].compactMap { $0 }.joined(separator: " && "),
             steps: ["コピー", "Mac のターミナルに貼る", "確認が出たら Enter"])
    }

    private static func chat(_ request: String, link: AgentLink?) -> String {
        [link.map(chatRegistration), request].compactMap { $0 }.joined(separator: "\n")
    }

    private static func dotRequest(_ link: AgentLink?) -> String {
        let address = link?.url ?? "前に渡した FELSTUNING の URL"
        return """
        FELSTUNING と直接 HTTP で対話してください。次の URL は私専用の鍵です。ほかの人やサービスに見せず、返信やログにも残さないでください。
        \(address)
        毎回この URL に POST し、次のヘッダーを明示してください。言語の既定の User-Agent だと 403 になることがあります。
        Content-Type: application/json
        User-Agent: Dot/1.0
        本文は JSON-RPC 2.0 です。まず道具と引数の形式を読みます。
        {"jsonrpc":"2.0","id":1,"method":"tools/list"}
        次に問いを取得します。
        {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_introduction"}}
        \(reread(for: .dot))result.structuredContent の rules に従い、知っていることだけで答えます。
        問いは 8 問で、答えの抜けに応じて深掘りが最大 3 問続きます。どの問いも飛ばさず、同じ深さで答えます。
        下の ID と KEY を返された id と question.key に、ANSWER を答えの文章に置き換えます。文章は 1 問 2,000 字までで、箇条書きでも構いません。私が言ったことには「本人の明言」、推測には「推測」と添えて区別します。分からなければ空の文字列にします。
        {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"answer_introduction","arguments":{"id":"ID","question":"KEY","answer":"ANSWER"}}}
        問いに follow_up があれば深掘りです。次の 1 を同じ番号に置き換えて答えます。
        {"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"answer_introduction","arguments":{"id":"ID","question":"KEY","follow_up":1,"answer":"ANSWER"}}}
        同じ対話の id と next.key で一問ずつ、next が null になるまで続けてください。各 POST の外側の id は増やし、inactive なら終了してください。
        """
    }

    private static func grokBotRequest(_ link: AgentLink?) -> String {
        let add = link.map { "次の URL を MCP サーバー（Streamable HTTP）として追加して。\n\($0.url)\n私専用の鍵です。ほかに見せないで。\n" } ?? ""
        return add + "FELSTUNING と対話して。get_introduction の rules に従い、answer_introduction で next が null まで答えて。"
    }

    static func request(for entry: AgentKind, first: Bool) -> String {
        "\(first ? "FELSTUNING とつながりました。初回の対話" : "FELSTUNING の対話")を始めてください。\(reread(for: entry))"
    }

    /// 記憶の場所まで書かないと、AI は手元の指示書だけを見て、タスクや予定を答えない。
    private static func reread(for entry: AgentKind) -> String {
        let memory = entry == .claudeCode ? "あなたの記憶（~/.claude/projects 以下の各フォルダの memory/MEMORY.md）"
            : "あなたの記憶やメモ、最近の作業の記録"
        return "答える前に、\(memory)を読み直して構いません。"
    }

    /// claude.ai のコネクタを足す画面。名前と URL が入った状態で開く。
    private static func connectorPage(for link: AgentLink) -> URL? {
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
