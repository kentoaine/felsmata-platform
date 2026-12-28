import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct IntroductionSheetTests {
    @Test func anUnopenedAppShowsTheCopyAndTheCurrentStep() async throws {
        let fixture = try TalkFixture()
        let talk = IntroductionTalk(store: fixture.store())
        await talk.connect(.grokBot)
        talk.copied(for: fixture.server.introduction, openFailed: true)
        let progress = try #require(try fixture.database.introductionProgress())
        let (window, host) = try mounted(AgentHandoffView(talk: talk, progress: progress))
        defer { window.isHidden = true }
        let rows = descendantAccessibilityElements(in: host.view)
        #expect(rows.first { $0.accessibilityLabel == "手順1、コピーしました" }?.accessibilityValue == "完了")
        #expect(rows.first { $0.accessibilityLabel == "手順2、Grok Bot に貼って送る" }?.accessibilityValue == "いまの手順")
        #expect(!rows.contains { $0.accessibilityLabel?.contains("fma_") == true })
    }

    @Test func theSpeakerRetriesWhenTheServerDidNotReturnAudio() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let name = "talk.\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let reply = Introduction(id: fixture.server.introduction, phase: .talking, expiresAt: .distantFuture,
                                 client: .muse, sourceLabel: "Muse", speechEnabled: true,
                                 turns: [.init(question: .role, ask: "役割は？", state: .asked, items: [])])
        let (window, host) = try mounted(NavigationStack {
            TalkView(talk: store.introduction, introduction: reply, shown: 0, active: true, api: store.api) { _ in }
        }.defaultAppStorage(defaults))
        defer { window.isHidden = true }
        func retryButton() -> NSObject? {
            descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == "声をもう一度取得" }
        }
        try await waitUntil { retryButton() != nil }
        var retried = false
        await fixture.server.before("POST") { retried = true }
        try #require(retryButton()?.accessibilityActivate() == true)
        try await waitUntil { retried }
        #expect(await fixture.server.bodies("POST", "/speech").count == 2)
        #expect(!defaults.bool(forKey: "introduction.muted"))
    }

    @Test func theCandidatesAreListedAsSoonAsTheOpenSheetHearsTheEnd() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        await store.introduction.connect(.codex)
        await fixture.server.answer(.tasks, ["図の配色をそろえる"], then: .review)
        try #require(store.inbox.isEmpty && store.introduction.introduction?.phase != .review)
        let (window, _) = try mounted(IntroductionSheet().environment(store).environment(\.scenePhase, .active))
        defer { window.isHidden = true }
        try await waitUntil { store.introduction.introduction?.phase == .review }
        try await waitUntil { !store.inbox.isEmpty }
    }

    @Test func leavingTheAppKeepsTheSameConnectionScreen() async throws {
        let store = try TalkFixture().store()
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let host = UIHostingController(rootView: Screen(store: store))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()
        let screen = try #require(host.children.first)
        #expect(host.children.count == 1)

        for left in [true, false] {
            host.rootView.left = left
            host.view.layoutIfNeeded()
            #expect(host.children == [screen])
        }
    }

    @Test func theFirstPressDuringOnboardingShowsTheConnectionScreen() async throws {
        let store = try TalkFixture().store()
        let (window, host) = try mounted(OnboardingAgentStart(answering: .constant(false)) { _ in }.environment(store))
        defer { window.isHidden = true }
        let connect = try #require(descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == "AIと始める" })

        #expect(connect.accessibilityActivate())

        try await waitUntil { host.presentedViewController != nil }
    }
}

private struct Screen: View {
    let store: Store
    var left = false

    var body: some View {
        IntroductionSheet()
            .environment(store)
            .environment(\.scenePhase, left ? .inactive : .active)
            .environment(\.redactionReasons, left ? .privacy : [])
    }
}
