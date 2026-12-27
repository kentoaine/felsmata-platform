import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct CallViewTests {
    @Test func lastFinishedCallAndPendingItemsLeadToHomeConfirmations() async throws {
        let now = TestDay.at(14)
        let store = try #require(SampleData.store(server: SampleServer(now: now)))
        store.tab = .call
        let finished = CallDTO(id: UUID(), kind: "manual", startedAt: TestDay.at(12, 5), endedAt: TestDay.at(12, 10), summary: "")
        store.recentCalls = [CallDTO(id: UUID(), kind: "manual", startedAt: now, summary: ""), finished]
        let items = ["準備", "片付け"].map {
            CallItemDTO(id: UUID(), callId: finished.id, itemGroup: "task", title: $0, detail: CallItemDetail())
        }
        store.pendingReviews = [PendingReview(call: finished, items: items)]
        store.inbox = [InboxItem(id: UUID(), title: "別の候補", symbol: "tray")]
        let waiting = TranscriptRecord(callId: UUID().uuidString, at: now, text: "")
        let working = TranscriptRecord(callId: UUID().uuidString, at: now, text: "")
        store.unfinishedCalls = [working, waiting]
        store.summarizingCallIDs.insert(working.callId)
        let view = CallView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 1400)
        defer { window.isHidden = true }
        func elements() -> [NSObject] { descendantAccessibilityElements(in: host.view) }
        try await waitUntil { elements().contains { $0.accessibilityLabel == "未確認　2件" } }
        let labels = elements().compactMap(\.accessibilityLabel)
        #expect(labels.contains("前回　今日 \(ClockTime.text(finished.startedAt))"))
        let retry = try #require(elements().first { $0.accessibilityLabel == "まとめ直す　1件" })
        #expect(retry.accessibilityValue == "今日 \(ClockTime.text(waiting.at))の文字起こしを再送")
        #expect(retry.accessibilityFrame.height >= 44)
        let button = try #require(elements().first { $0.accessibilityLabel == "未確認　2件" })
        #expect(button.accessibilityFrame.height >= 44)
        try #require(button.accessibilityActivate())
        #expect(store.showsConfirmations && store.tab == .home)
        #expect(store.activeCall == nil)
    }

    @Test func retryResumesOnlyTheFirstUnfinishedCallThatIsNotAlreadySending() async throws {
        let store = try #require(SampleData.store())
        store.tab = .call
        let calls = (0..<3).map { _ in TranscriptRecord(callId: UUID().uuidString, at: .now, text: "") }
        store.unfinishedCalls = calls
        store.summarizingCallIDs.insert(calls[0].callId)
        let view = CallView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 1400)
        defer { window.isHidden = true }
        let elements = descendantAccessibilityElements(in: host.view)
        #expect(!elements.contains { $0.accessibilityLabel?.hasPrefix("前回") == true })
        let button = try #require(elements.first { $0.accessibilityLabel == "まとめ直す　2件" })
        try #require(button.accessibilityActivate())
        let session = try #require(store.activeCall)
        #expect(session.callID == UUID(uuidString: calls[1].callId))
        #expect(store.tab == .call && !store.showsAIIntroduction)
        try await waitUntil { session.phase == .review }
    }

    @Test(arguments: [true, false])
    func finishingAReviewOpensTasksOnlyAfterApplying(accept: Bool) async throws {
        let store = try #require(SampleData.store(scene: .night, demo: .evening))
        await store.load()
        store.tab = .call
        SampleCalls.evening.present(in: store)
        let session = try #require(store.activeCall)
        let view = CallSessionView(session: session).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view)
        defer { window.isHidden = true }
        let label = accept ? "1件を反映" : "しない"
        func action() -> NSObject? {
            descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        try await waitUntil { action() != nil }
        try #require(action()?.accessibilityActivate() == true)
        try await waitUntil { store.activeCall == nil && store.pendingReviews.isEmpty }
        #expect(store.tab == (accept ? .tasks : .call))
    }
}
