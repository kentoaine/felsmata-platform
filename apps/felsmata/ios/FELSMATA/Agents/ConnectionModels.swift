import Foundation

struct McpConnection: Codable, Equatable, Identifiable {
    var id: UUID
    var clientName: String
    var redirectHost: String
    var createdAt: Date
    var lastUsedAt: Date?
    var lastScheduleReadAt: Date?
    var canPrepare: Bool?
    var canQueuePreparation: Bool?
    var canIntroduce: Bool? = nil

    /// 鍵つきの URL でつないだ接続には戻り先が無く、サーバーは決まった語を返す。
    var usesLink: Bool { redirectHost == "MCP" }
}

struct McpConnectionsResponse: Codable {
    var serverUrl: String
    var connections: [McpConnection]
}

struct McpPairing: Codable, Equatable {
    var code: String
    var expiresAt: Date
}
