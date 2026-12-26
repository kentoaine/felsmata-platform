import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct IntroductionReceiptsTests {
    @Test func recoveringAnAnswerNeverCrossesOwnersConnectionsOrReplacements() throws {
        let name = "receipt.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let owner = UUID(), grant = UUID(), original = UUID(), replacement = UUID(), other = UUID()
        let first = try #require(IntroductionReceipts(owner: owner, defaults: defaults))
        #expect(IntroductionReceipts(owner: nil, defaults: defaults) == nil)
        let until = Date.now.addingTimeInterval(600)
        first.remember(original, connection: grant, expiresAt: until)
        let next = try #require(IntroductionReceipts(owner: owner, defaults: defaults))
        #expect(next.awaitingReply(for: grant) == original)
        #expect(next.awaitingReply(for: other) == nil)
        let second = try #require(IntroductionReceipts(owner: UUID(), defaults: defaults))
        #expect(second.awaitingReply(for: grant) == nil)
        next.remember(replacement, connection: grant, expiresAt: until)
        first.confirmed(original, connection: grant)
        #expect(next.awaitingReply(for: grant) == replacement)
        next.remember(original, connection: other, expiresAt: .distantPast)
        #expect(next.awaitingReply(for: other) == nil)
        #expect(next.awaitingReply(for: grant) == replacement)
        first.clear()
        #expect(next.awaitingReply(for: grant) == nil)
    }
}
