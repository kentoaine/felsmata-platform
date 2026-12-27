import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct AIConsentTests {
    private func store(version: String?, at: String? = "2026-12-01T00:00:00Z") async throws -> Store {
        let store = try #require(SampleData.store())
        await store.load()
        store.profile?.aiConsentVersion = version
        store.profile?.aiConsentAt = at
        return store
    }

    @Test(arguments: [("ai-v2", true), ("ai-v1", true), ("ai-v3", false), (nil, false)] as [(String?, Bool)])
    func onlyPeopleWhoAgreedToAnEarlierVersionAreAskedAgain(version: String?, asked: Bool) async throws {
        let store = try await store(version: version)
        #expect(store.profile?.hasOutdatedAIConsent == asked)
        store.confirmOutdatedAIConsent()
        #expect(store.showsAIIntroduction == asked && store.callAfterAIIntroduction == nil)
    }

    @Test func theQuestionAppearsOnOpeningOnceAndStartsNoCall() async throws {
        let store = try await store(version: "ai-v2")
        let (window, host) = try mounted(RootView().environment(store).environment(\.accessibilityEnabled, true))
        defer { window.isHidden = true }
        try await waitUntil("確認が開く") { host.presentedViewController != nil }
        func labels() -> [String] {
            host.presentedViewController.map { descendantAccessibilityElements(in: $0.view).compactMap(\.accessibilityLabel) } ?? []
        }
        try await waitUntil("増えたことを伝える") { labels().contains(SettingsCopy.consentChanged) }
        #expect(labels().contains(SettingsCopy.callSharing))
        #expect(labels().contains("閉じる") && !labels().contains("電話で話す"))
        store.showsAIIntroduction = false
        try await waitUntil("確認が閉じる") { host.presentedViewController == nil }
        #expect(store.activeCall == nil)
        store.confirmOutdatedAIConsent()
        #expect(!store.showsAIIntroduction)
        store.startCall()
        #expect(store.activeCall != nil)
        #expect(store.callStartInput(kind: .manual).eventTitles.isEmpty)
    }

    @Test func agreeingAgainTakesOneTapAndClosesTheQuestion() async throws {
        let store = try await store(version: "ai-v2")
        let (window, host) = try mounted(RootView().environment(store).environment(\.accessibilityEnabled, true))
        defer { window.isHidden = true }
        func agree() -> NSObject? {
            host.presentedViewController.flatMap { sheet in
                descendantAccessibilityElements(in: sheet.view).first { $0.accessibilityLabel == "同意する" }
            }
        }
        try await waitUntil("同意のボタンが出る") { agree() != nil }
        #expect(agree()?.accessibilityActivate() == true)
        try await waitUntil("確認が閉じる") { host.presentedViewController == nil }
        #expect(store.profile?.allowsAdditionalAI == true && store.profile?.hasOutdatedAIConsent == false)
        #expect(store.activeCall == nil)
    }

    @Test func aRunningConversationWaitsForTheNewConsentButEndsWhenItIsWithdrawn() async throws {
        let store = try TalkFixture().store()
        let talk = store.introduction
        await talk.connect(.codex)
        #expect(talk.isOpen)
        store.profile?.aiConsentVersion = "ai-v2"
        #expect(!talk.allowed && talk.isOpen)
        store.profile?.aiConsentVersion = AIConsent.currentVersion
        #expect(talk.allowed && talk.isOpen)
        store.profile?.aiConsentVersion = nil
        store.profile?.aiConsentAt = nil
        #expect(!talk.isOpen)
    }
}
