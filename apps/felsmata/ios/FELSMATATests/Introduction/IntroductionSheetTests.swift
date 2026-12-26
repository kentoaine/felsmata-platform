import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct IntroductionSheetTests {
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
        let (window, host) = try mounted(OnboardingAgentStart(answering: .constant(false)) {}.environment(store))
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
