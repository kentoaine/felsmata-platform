import Foundation
import Observation

extension McpConnection {
    enum ScheduleStatus { case waiting, active, possiblyStopped }

    private static let readInterval: TimeInterval = 24 * 60 * 60

    var statusDeadline: Date {
        (lastScheduleReadAt ?? createdAt).addingTimeInterval(Self.readInterval)
    }

    func scheduleStatus(at now: Date) -> ScheduleStatus {
        guard now < statusDeadline else { return .possiblyStopped }
        return lastScheduleReadAt == nil ? .waiting : .active
    }
}

@MainActor @Observable
final class AgentConnections {
    enum Pairing: Equatable {
        case idle, issuing, available(McpPairing), expired, failed
    }

    private let api: APIClient
    private(set) var serverURL = ""
    private(set) var connections: [McpConnection] = []
    private(set) var pairing = Pairing.idle
    private(set) var busy = false
    private(set) var loadFailed = false
    private(set) var revokeFailed = false

    init(api: APIClient) { self.api = api }

    var server: AgentServer? {
        loadFailed ? nil : AgentServer(serverURL, apiBaseURL: api.baseURL)
    }

    func updateDates(from now: Date) -> [Date] {
        var dates = connections.map(\.statusDeadline)
        if case .available(let offer) = pairing { dates.append(offer.expiresAt) }
        return [now] + dates.filter { $0 > now }.sorted()
    }

    func reload(offerPairingIfEmpty: Bool = true) async {
        expirePairing(at: .now)
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await fetchConnections(offerPairingIfEmpty: offerPairingIfEmpty)
    }

    private func fetchConnections(offerPairingIfEmpty: Bool = true) async {
        do {
            let response: McpConnectionsResponse = try await api.get("/v1/mcp/connections")
            guard !Task.isCancelled else { return }
            serverURL = response.serverUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            let known = Set(connections.map(\.id))
            if response.connections.contains(where: { !known.contains($0.id) }) {
                pairing = .idle
            }
            connections = response.connections
            loadFailed = serverURL.isEmpty
            if offerPairingIfEmpty, connections.isEmpty, pairing == .idle, server != nil { await issuePairing() }
        } catch {
            if !Task.isCancelled { loadFailed = true }
        }
    }

    func startPairing() async {
        guard !busy, server != nil else { return }
        expirePairing(at: .now)
        if case .available = pairing { return }
        busy = true
        defer { busy = false }
        await issuePairing()
    }

    func expirePairing(at now: Date) {
        if case .available(let offer) = pairing, offer.expiresAt <= now {
            pairing = .expired
        }
    }

    private func issuePairing() async {
        pairing = .issuing
        do {
            let offer: McpPairing = try await Task { [api] in
                try await api.send("POST", "/v1/mcp/pairing", [String: String]())
            }.value
            pairing = .available(offer)
            expirePairing(at: .now)
        } catch {
            pairing = .failed
        }
    }

    func revoke(_ id: UUID) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.delete("/v1/mcp/connections/\(id.uuidString)")
            connections.removeAll { $0.id == id }
            revokeFailed = false
            await fetchConnections(offerPairingIfEmpty: false)
        } catch {
            revokeFailed = true
        }
    }
}
