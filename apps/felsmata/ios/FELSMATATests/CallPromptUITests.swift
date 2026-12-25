import SwiftUI
import Testing
import XCTest
@testable import FELSMATA

@MainActor
extension TaskListingTests {
    @Test func anotherStartExplainsWhyTheCurrentTimerIsStillRunning() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan))
        await store.load()
        let first = try #require(store.nowCard.piece)
        let other = try #require(store.plan?.decision?.blocks.first { $0.actionId != first.actionId })
        store.startNow(first)
        defer { store.handleFocus(.stop) }
        await store.respondToReminder(.start(.init(taskID: other.taskId, nodeID: other.actionId)))
        #expect(store.focus == first.target)
        let (window, host) = try mounted(FocusView().environment(store).environment(\.accessibilityEnabled, true))
        defer { window.isHidden = true }
        func labels(in view: UIView) -> [String] {
            accessibilityElements(in: view).compactMap(\.accessibilityLabel) + view.subviews.flatMap { labels(in: $0) }
        }
        let text = labels(in: host.view)
        #expect(text.contains("今の集中を終えてから始められます。"))
        store.handleFocus(.pause)
        #expect(store.focusStartNotice == nil)
    }

    @Test func permissionsLeaveTheFirstHomeChoiceOpen() async throws {
        let store = try #require(SampleData.store(scene: .usual, onboarded: false, demo: .prompts))
        await store.load()
        let permissions = OnboardingPermissions(choices: .constant(.init()))
            .environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(permissions)
        defer { window.isHidden = true }
        let labels = accessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(labels.contains { $0.contains("ヘルスケア") })
        #expect(!labels.contains(SettingsCopy.ladderSharing))
        #expect(!store.callPrompts.needsNotice(store.profile))
        store.profile?.onboardedAt = Timestamp.format(store.sources.now())
        #expect(store.callPrompts.needsNotice(store.profile))
        #expect(!store.sharesCallPlan)
    }

    @Test func readingTheNoticeDoesNotChooseAnAnswer() async throws {
        let store = try #require(SampleData.store(scene: .usual, demo: .prompts))
        await store.load()
        var visible = false
        let notice = ScrollView {
            CallPromptNotice(canRead: true).onScrollVisibilityChange { visible = $0 }
        }
        .environment(store).environment(\.accessibilityEnabled, true)
        let (window, _) = try mounted(notice)
        defer { window.isHidden = true }
        let shown = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in visible }, object: nil)
        try #require(await XCTWaiter.fulfillment(of: [shown], timeout: 3) == .completed)
        #expect(store.callPrompts.choice == .undecided)
        #expect(store.callPrompts.needsNotice(store.profile))
        #expect(!store.sharesCallPlan)
    }

    @Test(arguments: ["ふつう", "控えめ", "使わない", "閉じる"])
    func onlyAnExplicitAnswerDismissesTheNotice(button: String) async throws {
        let store = try #require(SampleData.store(scene: .usual, demo: .prompts))
        await store.load()
        let notice = CallPromptNotice(canRead: true).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(notice)
        defer { window.isHidden = true }
        let option = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel == button })
        try #require(option.accessibilityActivate())
        let expected: CallPrompts.Choice = switch button {
        case "ふつう": .on(.normal)
        case "控えめ": .on(.gentle)
        default: .off
        }
        #expect(store.callPrompts.choice == expected)
        #expect(!store.callPrompts.needsNotice(store.profile))
        #expect(store.sharesCallPlan == (expected != .off))
    }
}
