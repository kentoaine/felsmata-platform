import Foundation

/// AI に渡す、鍵つきの接続先。URL を持つ人はこの人の予定を読めるので、コピーと共有のほかには出さない。
struct AgentLink: Codable, Equatable {
    let connectionId: UUID
    let url: String
    let expiresAt: Date

    /// このアプリのサーバーを指し、形も契約どおりか。Mac のターミナルで実行する文に入れるので、ほかの文字は通さない。
    func isValid(for apiBaseURL: URL) -> Bool {
        guard apiBaseURL.scheme?.lowercased() == "https", (apiBaseURL.port ?? 443) == 443,
              let parts = url.wholeMatch(of: /https:\/\/([a-z0-9.-]+)\/mcp\?k=fma_[A-Za-z0-9_-]{43}/) else { return false }
        return String(parts.1) == apiBaseURL.host?.lowercased()
    }
}
