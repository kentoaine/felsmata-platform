import Foundation
import Observation

@MainActor @Observable
final class AgentIntroductionSession {
    enum Problem: Equatable {
        case signedOut, permission, expired, changed, interrupted, invalidResponse
    }

    struct Link: Equatable {
        let connectionID: UUID
        let introductionID: UUID
        var path: String { "/v1/mcp/introductions/\(introductionID.uuidString)" }
    }

    struct Candidate: Identifiable {
        let connection: McpConnection
        let exchange: AgentIntroduction
        let item: AgentIntroduction.Item
        var id: UUID { exchange.id }
    }

    enum Screen: Equatable {
        case choosing
        case conversation(McpConnection, AgentIntroduction)
        case paused(Link)
        case problem(Problem, Link?)
        case ended
    }

    enum Operation { case connecting, checking, answering, ending }

    private struct Decision: Encodable {
        let topic: String?
        let key: String?
        let accept: Bool

        init(item: AgentIntroduction.Item, accept: Bool) {
            topic = item.detail == nil ? item.topic : nil
            key = item.detail == nil ? nil : item.topic
            self.accept = accept
        }
    }

    private let format: AgentIntroduction.Format
    private let store: Store
    private let owner: UUID?
    private let receipts: IntroductionReceipts?
    private(set) var screen = Screen.choosing
    private(set) var operation: Operation?
    private(set) var refreshFailed = false
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var reflected: Set<String> = []

    init(store: Store, defaults: UserDefaults? = nil, candidate: Candidate? = nil, format: AgentIntroduction.Format = .current) {
        self.format = format
        self.store = store
        owner = store.profile?.userId
        receipts = IntroductionReceipts(owner: owner, defaults: defaults ?? (store.database.owner == nil ? nil : .standard))
        if let candidate, choices.contains(where: { $0.id == candidate.connection.id }),
           store.intake.introductions[candidate.connection.id] == candidate.exchange {
            screen = .conversation(candidate.connection, candidate.exchange)
        }
    }

    var isOwner: Bool {
        guard let owner, store.profile?.userId == owner, !store.schedulingStopped else { return false }
        return store.database.owner == nil || store.database.owner == owner
    }

    var allowed: Bool { isOwner && store.profile?.allowsAdditionalAI == true }

    var choices: [McpConnection] {
        guard allowed else { return [] }
        return store.preparationConnections.filter { $0.canIntroduce == true }
    }

    var busy: Bool { operation != nil }

    func refreshPending() async {
        guard allowed, let receipts, receipts.hasOpenIntroductions else { return }
        await chooseAgain()
        for connection in choices {
            guard let id = receipts.awaitingReply(for: connection.id) else { continue }
            reflected = []
            await read(Link(connectionID: connection.id, introductionID: id))
        }
    }

    func chooseAgain() async {
        guard !busy else { return }
        screen = .choosing
        reflected = []
        refreshFailed = false
        if allowed { await store.agentConnections.reload(offerPairingIfEmpty: false) }
    }

    func start(_ id: UUID) async {
        guard screen == .choosing, !busy, !Task.isCancelled, choices.contains(where: { $0.id == id }) else { return }
        if let pending = receipts?.awaitingReply(for: id) {
            await read(Link(connectionID: id, introductionID: pending))
            return
        }
        await request(.connecting, connectionID: id) {
            try await self.format.send("POST", "/v1/mcp/introductions", ["connectionId": id], api: self.store.api)
        }
    }

    func check() async {
        switch screen {
        case .conversation(let connection, let introduction):
            await read(Link(connectionID: connection.id, introductionID: introduction.id))
        case .problem(_, .some(let current)):
            screen = .paused(current)
            await resume()
        default:
            return
        }
    }

    private func read(_ link: Link) async {
        await request(.checking, connectionID: link.connectionID, link: link) {
            try await self.format.read(link.path, api: self.store.api)
        }
    }

    func answer(_ item: AgentIntroduction.Item, accept: Bool) async {
        guard case .conversation(let connection, let introduction) = screen,
              introduction.current == item, !busy else { return }
        guard introduction.expiresAt > .now else {
            forget(introduction.id, connectionID: connection.id)
            screen = .problem(.expired, nil)
            return
        }
        let link = Link(connectionID: connection.id, introductionID: introduction.id)
        let decision = Decision(item: item, accept: accept)
        await request(.answering, connectionID: connection.id, link: link) {
            let updated: AgentIntroduction
            do {
                updated = try await self.format.send("PATCH", link.path, decision, api: self.store.api)
            } catch APIClient.Failure.server(409, _) {
                guard !Task.isCancelled, self.allowed, self.operation == .answering else { return nil }
                return try await self.format.read(link.path, api: self.store.api)
            }
            guard let result = updated.items.first(where: { $0.topic == item.topic }),
                  result.answer != .pending, (result.answer == .declined) != accept else {
                throw APIClient.Failure.server(status: 409, code: "introduction_changed")
            }
            return updated
        }
    }

    func end() async {
        guard case .conversation(let connection, let introduction) = screen, !busy else { return }
        let link = Link(connectionID: connection.id, introductionID: introduction.id)
        await request(.ending, connectionID: connection.id, link: link) {
            try await self.store.api.delete(link.path + self.format.suffix)
            return nil
        }
    }

    func pause() {
        generation += 1
        operation = nil
        if case .conversation(let connection, let introduction) = screen {
            screen = .paused(Link(connectionID: connection.id, introductionID: introduction.id))
        }
    }

    func resume() async {
        guard allowed else {
            screen = isOwner ? .choosing : .problem(.signedOut, nil)
            return
        }
        switch screen {
        case .choosing:
            await chooseAgain()
        case .paused(let link):
            let current = generation
            await store.agentConnections.reload(offerPairingIfEmpty: false)
            guard current == generation, !Task.isCancelled, screen == .paused(link) else { return }
            if store.agentConnections.loadFailed {
                screen = .problem(.interrupted, link)
            } else {
                await read(link)
            }
        default:
            break
        }
    }

    func validateAccess() {
        guard case .conversation(let connection, _) = screen, !store.agentConnections.busy else { return }
        _ = verifiedConnection(connection.id)
    }

    private func verifiedConnection(_ id: UUID) -> McpConnection? {
        guard let connection = choices.first(where: { $0.id == id }) else {
            pause()
            screen = .problem(isOwner ? .permission : .signedOut, nil)
            return nil
        }
        return connection
    }

    private func forget(_ id: UUID, connectionID: UUID) {
        receipts?.confirmed(id, connection: connectionID)
        if store.intake.introductions[connectionID]?.id == id {
            store.intake.introductions.removeValue(forKey: connectionID)
        }
    }

    private func request(_ action: Operation, connectionID: UUID, link: Link? = nil,
                         perform: () async throws -> AgentIntroduction?) async {
        guard !busy, !Task.isCancelled, verifiedConnection(connectionID) != nil else { return }
        operation = action
        let current = generation
        defer { if generation == current { operation = nil } }
        do {
            let reply = try await perform()
            guard generation == current, !Task.isCancelled, verifiedConnection(connectionID) != nil else { return }
            guard let reply else {
                if let link { forget(link.introductionID, connectionID: connectionID) }
                screen = .ended
                return
            }
            guard link == nil || reply.id == link?.introductionID else {
                store.intake.introductions.removeValue(forKey: connectionID)
                screen = .problem(.invalidResponse, nil)
                return
            }
            guard reply.expiresAt > .now else {
                forget(reply.id, connectionID: connectionID)
                screen = .problem(.expired, nil)
                return
            }
            await reflect(reply, generation: current)
            guard generation == current, !Task.isCancelled, let connection = verifiedConnection(connectionID) else { return }
            if reply.phase == .done && !refreshFailed {
                forget(reply.id, connectionID: connectionID)
            } else {
                receipts?.remember(reply.id, connection: connectionID, expiresAt: reply.expiresAt)
                store.intake.introductions[connectionID] = reply.current == nil ? nil : reply
            }
            screen = .conversation(connection, reply)
        } catch {
            guard generation == current, !Task.isCancelled else { return }
            switch error {
            case APIClient.Failure.signedOut:
                store.intake.introductions.removeValue(forKey: connectionID)
                screen = .problem(.signedOut, nil)
            case APIClient.Failure.server(403, _):
                if let link { forget(link.introductionID, connectionID: connectionID) }
                screen = .problem(.permission, nil)
                await refreshConsent(generation: current)
            case APIClient.Failure.server(404, _), APIClient.Failure.server(410, _):
                if let link { forget(link.introductionID, connectionID: connectionID) }
                screen = .problem(.expired, nil)
                await refreshConsent(generation: current)
            case APIClient.Failure.server(409, _):
                screen = .problem(.changed, link)
            case is DecodingError:
                screen = .problem(.invalidResponse, link)
            default:
                screen = .problem(.interrupted, link)
            }
        }
    }

    private func refreshConsent(generation current: Int) async {
        let requestedAt = store.profile?.aiConsentAt
        guard allowed, let me: MeResponse = try? await store.api.get("/v1/me"),
              current == generation, !Task.isCancelled, isOwner, var profile = store.profile else { return }
        guard me.profile.userId == owner else {
            screen = .problem(.signedOut, nil)
            return
        }
        if !me.profile.allowsAdditionalAI, profile.aiConsentAt == requestedAt {
            profile.aiConsentVersion = me.profile.aiConsentVersion
            profile.aiConsentAt = me.profile.aiConsentAt
            store.profile = profile
        }
    }

    private func reflect(_ reply: AgentIntroduction, generation current: Int) async {
        let changed = reply.items.filter { ($0.answer == .accepted || $0.answer == .exists) && !reflected.contains($0.topic) }
        guard !changed.isEmpty else { return }
        if changed.contains(where: { $0.kind == .memory }) { await store.refreshContext(introduced: changed) }
        guard generation == current, allowed, !Task.isCancelled else { return }
        let updated = await store.refreshPlan(reloadingTasks: changed.contains { $0.kind == .task })
        guard generation == current, allowed, !Task.isCancelled else { return }
        refreshFailed = !updated
        if updated { reflected.formUnion(changed.map(\.topic)) }
    }
}

extension Store {
    var introductionCandidates: [AgentIntroductionSession.Candidate] {
        guard !intake.introductions.isEmpty, let profile, profile.allowsAdditionalAI, !schedulingStopped,
              database.owner == nil || database.owner == profile.userId else { return [] }
        return preparationConnections.compactMap { connection in
            guard connection.canIntroduce == true, let exchange = intake.introductions[connection.id],
                  exchange.expiresAt > .now, let item = exchange.current else { return nil }
            return .init(connection: connection, exchange: exchange, item: item)
        }
    }
}
