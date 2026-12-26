import Foundation
import Testing
@testable import FELSMATA

struct AgentHandoffTests {
    private let api = URL(string: "https://work.invalid")!
    private static let address = "https://work.invalid/mcp?k=fma_" + String(repeating: "a", count: 43)
    private let link = AgentLink(connectionId: UUID(), url: address, expiresAt: .distantFuture)

    @Test func onePasteAddsTheConnectionAndStartsTheTalk() {
        let url = Self.address
        #expect(AgentHandoff.text(for: .claudeCode, link: link) == """
        claude mcp remove -s user felsmata >/dev/null 2>&1; claude mcp add --transport http --scope user felsmata '\(url)' && \
        claude '\(AgentHandoff.request(for: .claudeCode, first: true))' \
        --allowedTools 'mcp__felsmata__get_introduction,mcp__felsmata__answer_introduction'
        """)
        #expect(AgentHandoff.text(for: .codex, link: link) == """
        codex mcp add -c 'mcp_oauth_credentials_store="disabled"' felsmata --url '\(url)' && \
        codex -c 'mcp_servers.felsmata.tools.get_introduction.approval_mode="approve"' \
        -c 'mcp_servers.felsmata.tools.answer_introduction.approval_mode="approve"' \
        '\(AgentHandoff.request(for: .codex, first: true))'
        """)
        #expect(AgentHandoff.text(for: .grokBuild, link: link) == """
        grok mcp add --transport http felsmata '\(url)' && \
        grok --allow 'MCPTool(felsmata__get_introduction)' --allow 'MCPTool(felsmata__answer_introduction)' \
        '\(AgentHandoff.request(for: .grokBuild, first: true))'
        """)
    }

    @Test(arguments: AgentEntry.allCases)
    func quotesStayBalancedAndAConnectedAgentGetsNoAddress(entry: AgentEntry) {
        #expect(!AgentHandoff.request(for: entry, first: true).contains("'"))
        let first = AgentHandoff.text(for: entry, link: link)
        #expect(first.contains(link.url) == (entry != .claudeApp))
        #expect(first.contains("\n") == (entry.place == .chat))
        let again = AgentHandoff.text(for: entry, link: nil)
        #expect(!again.contains("https://"))
        #expect(!again.contains("mcp add"))
    }

    @Test func theConnectorPageCarriesTheWholeAddress() throws {
        let page = try #require(AgentHandoff.connectorPage(for: link))
        let items = try #require(URLComponents(url: page, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(page.host == "claude.ai")
        #expect(items.first { $0.name == "connectorUrl" }?.value == link.url)
        #expect(items.count == 3)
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
