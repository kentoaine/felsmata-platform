import Foundation
import Testing
@testable import FELSMATA

struct AgentHandoffTests {
    private let api = URL(string: "https://work.invalid")!
    private static let address = "https://work.invalid/mcp?k=fma_" + String(repeating: "a", count: 43)
    private let link = AgentLink(connectionId: UUID(), url: address, expiresAt: .distantFuture)

    @Test func onePasteAddsTheConnectionAndStartsTheTalk() {
        let url = Self.address
        #expect(AgentKind.claudeCode.handoff(link: link).text == """
        claude mcp remove -s user felsmata >/dev/null 2>&1; claude mcp add --transport http --scope user felsmata '\(url)' && \
        claude '\(AgentHandoff.request(for: .claudeCode, first: true))' \
        --allowedTools 'mcp__felsmata__get_introduction,mcp__felsmata__answer_introduction'
        """)
        #expect(AgentKind.codex.handoff(link: link).text == """
        codex mcp add -c 'mcp_oauth_credentials_store="disabled"' felsmata --url '\(url)' && \
        codex -c 'mcp_servers.felsmata.tools.get_introduction.approval_mode="approve"' \
        -c 'mcp_servers.felsmata.tools.answer_introduction.approval_mode="approve"' \
        '\(AgentHandoff.request(for: .codex, first: true))'
        """)
        #expect(AgentKind.grokBuild.handoff(link: link).text == """
        grok mcp add --transport http felsmata '\(url)' && \
        grok --allow 'MCPTool(felsmata__get_introduction)' --allow 'MCPTool(felsmata__answer_introduction)' \
        '\(AgentHandoff.request(for: .grokBuild, first: true))'
        """)
    }

    @Test func theChooserGroupsTheAppsFirstAndLeavesOtherLast() {
        #expect(AgentKind.apps == [.claude, .muse, .dot, .grokBot])
        #expect(AgentKind.terminals == [.claudeCode, .codex, .grokBuild])
        #expect(AgentKind.apps + AgentKind.terminals + [.other] == AgentKind.allCases)
        #expect(AgentKind.allCases.map(\.rawValue) == ["claude", "muse", "dot", "grok_bot", "claude_code", "codex", "grok_build", "other"])
        #expect(AgentKind.claude.title == "Claude のアプリ")
        #expect(AgentKind.allCases.map(\.name) == ["Claude", "Muse", "Dot", "Grok Bot", "Claude Code", "Codex", "Grok Build", "そのほかの AI"])
    }

    @Test(arguments: AgentKind.allCases)
    func eachChoiceHasOneRouteAndOnlyTheFirstRequestCanContainTheKey(entry: AgentKind) throws {
        #expect(!AgentHandoff.request(for: entry, first: true).contains("'"))
        let route = entry.handoff(link: link)
        #expect(route.text.contains(link.url) == (entry != .claude))
        #expect(!route.preview.contains("fma_"))
        #expect(!route.preview.contains(String(repeating: "a", count: 43)))
        let again = entry.handoff(link: nil)
        #expect(!again.text.contains("https://"))
        #expect(!again.text.contains("mcp add"))
        #expect(again.url?.absoluteString.contains("fma_") != true)
        #expect(route.place == (AgentKind.terminals.contains(entry) ? .terminal : .app))
        switch entry {
        case .claude:
            #expect(route.steps == ["コピーして Claude を開く", "Claude で追加する", "新しい会話に貼って送る"])
            #expect(route.text == AgentHandoff.request(for: .claude, first: true))
            let url = try #require(route.url)
            let parts = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
            #expect(parts.scheme == "https" && parts.host == "claude.ai" && parts.path == "/customize/connectors")
            #expect(parts.queryItems == [
                URLQueryItem(name: "modal", value: "add-custom-connector"), URLQueryItem(name: "connectorName", value: "felsmata"),
                URLQueryItem(name: "connectorUrl", value: link.url),
            ])
            #expect(again.url == nil && again.steps.count == 2)
        case .muse, .dot:
            #expect(route.steps == ["コピーして \(entry.name) を開く", "貼って送る"])
            #expect(route.url?.absoluteString == (entry == .muse ? "https://muse.ai/chat" : "https://chatgpt.com/dots"))
            if entry == .muse { #expect(route.text.contains("Streamable HTTP")) }
        case .grokBot:
            #expect(route.steps == ["Grok Bot を開く", "送る（文がなければ貼る）"])
            #expect(entry.handoff(link: link, state: .openFailed).steps[1] == "Grok Bot に貼って送る")
        case .claudeCode, .codex, .grokBuild:
            #expect(route.steps == ["コピー", "Mac のターミナルに貼る", "確認が出たら Enter"])
            #expect(route.url == nil && !route.text.contains("\n"))
        case .other:
            #expect(route.steps == ["コピー", "いつもの AI に貼って送る"])
            #expect(route.url == nil && route.text.contains("Streamable HTTP"))
        }
    }

    @Test func grokBotOpensWithTheExactCopiedTextWithinTheLimit() throws {
        let host = String(repeating: "a", count: 63) + "." + String(repeating: "b", count: 63) + ".workers.dev"
        let longLink = AgentLink(connectionId: UUID(), url: link.url.replacing("work.invalid", with: host), expiresAt: .distantFuture)
        let route = AgentKind.grokBot.handoff(link: longLink)
        let url = try #require(route.url)
        #expect(url.absoluteString.hasPrefix("grokbot://app/v1/prompt?text="))
        #expect(url.absoluteString.count <= 1000)
        #expect(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems == [URLQueryItem(name: "text", value: route.text)])
        #expect(route.text.contains("MCP サーバー（Streamable HTTP）") && route.text.contains("get_introduction"))
        #expect(route.text.contains(longLink.url) && route.text.contains("answer_introduction"))
    }

    @Test func dotGetsValidRequestsForDirectHTTPInOrder() throws {
        let text = AgentKind.dot.handoff(link: link).text
        for required in ["POST", "JSON-RPC 2.0", "Content-Type: application/json", "User-Agent: Dot/1.0", "403",
                         "私専用の鍵", "ほかの人やサービスに見せず", "rules", "question.key", "next.key", "next が null",
                         "8 問", "最大 3 問", "2,000 字まで", "follow_up", "「本人の明言」", "「推測」", "空の文字列", "最近の作業の記録を読み直して"] {
            #expect(text.contains(required), "依頼文から抜けた内容「\(required)」")
        }
        #expect(!text.contains("MCP") && !text.contains("initialize") && !text.contains("items"))
        let examples = try text.split(separator: "\n").filter { $0.first == "{" }.map {
            try JSONSerialization.jsonObject(with: Data($0.utf8)) as? NSDictionary
        }
        #expect(examples == [
            ["jsonrpc": "2.0", "id": 1, "method": "tools/list"],
            ["jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": ["name": "get_introduction"]],
            ["jsonrpc": "2.0", "id": 3, "method": "tools/call",
             "params": ["name": "answer_introduction", "arguments": ["id": "ID", "question": "KEY", "answer": "ANSWER"]]],
            ["jsonrpc": "2.0", "id": 4, "method": "tools/call",
             "params": ["name": "answer_introduction", "arguments": ["id": "ID", "question": "KEY", "follow_up": 1, "answer": "ANSWER"]]],
        ])
    }

    @Test(arguments: [
        "https://other.invalid/mcp?k=fma_" + String(repeating: "a", count: 43),
        "http://work.invalid/mcp?k=fma_" + String(repeating: "a", count: 43),
        "https://work.invalid/mcp?k=fma_" + String(repeating: "a", count: 42) + "'",
        "https://work.invalid/mcp?k=fma_" + String(repeating: "a", count: 43) + "'; echo",
        "https://work.invalid/mcp",
    ])
    func refusesAddressesThatDoNotMatchTheContract(address: String) {
        #expect(link.isValid(for: api))
        #expect(!AgentLink(connectionId: UUID(), url: address, expiresAt: .distantFuture).isValid(for: api))
    }
}
