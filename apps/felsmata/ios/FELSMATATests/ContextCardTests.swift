import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
extension TaskListingTests {
    @Test(arguments: [DynamicTypeSize.large, .accessibility3])
    func aGuessIsMarkedAndItsEvidenceOpensBeforeAnswering(size: DynamicTypeSize) async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let guess = try #require(store.intake.pending.first { $0.isInferred })
        let evidence = try #require(guess.evidence)
        let view = ContextCard(item: guess).environment(store).dynamicTypeSize(size).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 700)
        defer { window.isHidden = true }
        func elements() -> [NSObject] {
            host.view.layoutIfNeeded()
            return accessibilityElements(in: host.view)
        }
        func contains(_ text: String) -> Bool { elements().contains { $0.accessibilityLabel?.contains(text) == true } }
        #expect(contains(guess.statement) && contains("AI の推測"))
        #expect(!contains(evidence))
        let toggle = try #require(elements().first { $0.accessibilityLabel == "根拠" })
        try #require(toggle.accessibilityActivate())
        #expect(contains(evidence))
        #expect(store.intake.pending.contains(guess))
        let labels = elements().compactMap(\.accessibilityLabel)
        #expect(labels.contains("そう") && labels.contains("ちがう"))
    }
}
