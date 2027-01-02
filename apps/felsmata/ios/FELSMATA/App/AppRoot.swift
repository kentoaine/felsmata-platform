import SwiftUI

enum AppTab: Hashable {
    case home, condition, tasks, call
}

struct AppRoot: View {
    @Environment(AppModel.self) private var model
    @Environment(Auth.self) private var auth

    var body: some View {
        Group {
            if let store = model.store {
                ZStack {
                    if !store.isLoaded, store.failed {
                        ConnectionFailedView(note: store.failureNote) {
                            store.failed = false
                            Task { await model.refresh(.load) }
                        }
                    } else if !store.isLoaded {
                        HomeSkeleton()
                    } else if store.needsOnboarding {
                        OnboardingView()
                    } else {
                        RootView().modifier(ForegroundRecovery())
                    }
                }
                .fullScreenCover(isPresented: Binding(get: { store.showsFocus }, set: { showing in
                    if !showing && store.showsFocus { store.handleFocus(.stop) }
                })) {
                    FocusView().interactiveDismissDisabled()
                }
                .environment(store)
                .task(id: store.sharesCallPlan) {
                    if store.profile != nil { await model.registerDevice() }
                }
            } else if auth.state == .signedOut {
                SignInView()
            } else {
                HomeSkeleton()
            }
        }
        .task(id: auth.state) {
            if case .signedIn(let user) = auth.state, model.storeOwner != user.id { await model.openStore() }
        }
    }
}

private struct ConnectionFailedView: View {
    let note: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 18) {
            Image("full_worry")
                .resizable()
                .scaledToFit()
                .frame(width: 180, height: 180)
                .background(Theme.glow.frame(width: 340, height: 340))
                .accessibilityHidden(true)
            BubbleText(text: "つながらない。")
            RoundButton(symbol: "arrow.clockwise", label: "もう一度", action: retry)
            Text(note)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.text3)
                .monospacedDigit()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
    }
}

struct RootView: View {
    @Environment(Store.self) private var store
    @State private var startAfterIntroduction = false
    @State private var eveningReview: UUID?

    var body: some View {
        @Bindable var store = store
        TabView(selection: $store.tab) {
            NavigationStack {
                HomeView()
                    .toolbar(.hidden, for: .navigationBar)
                    .navigationDestination(isPresented: $store.showsConfirmations) {
                        ConfirmationsView()
                    }
            }
            .tabItem { Label("ホーム", systemImage: "house") }
            .tag(AppTab.home)
            ConditionView()
                .tabItem { Label("コンディション", systemImage: "waveform.path.ecg") }
                .tag(AppTab.condition)
            TasksView()
                .tabItem { Label("タスク", systemImage: "checklist") }
                .tag(AppTab.tasks)
            CallView()
                .tabItem { Label("通話", systemImage: "phone") }
                .tag(AppTab.call)
        }
        .contextIntake()
        .sheet(item: $store.progressDestination) { destination in
            TaskTreeProgressView(destination: destination)
        }
        .sheet(isPresented: $store.showsSettings) {
            SettingsView()
        }
        .sheet(isPresented: $store.showsCapacity) {
            CapacitySheet()
        }
        .sheet(isPresented: $store.showsAIIntroduction, onDismiss: {
            if startAfterIntroduction, let call = store.callAfterAIIntroduction { store.startCall(call) }
            startAfterIntroduction = false
        }) {
            NavigationStack {
                AIConsentSettings(presentation: .sheet(startCall: store.callAfterAIIntroduction == nil ? nil : { startAfterIntroduction = true }))
            }
        }
        .onChange(of: store.profile?.hasOutdatedAIConsent, initial: true) { store.confirmOutdatedAIConsent() }
        .background {
            Color.clear.fullScreenCover(item: $store.activeCall, onDismiss: {
                defer { eveningReview = nil }
                if eveningReview != nil, store.activeCall == nil, eveningReview == store.profile?.userId {
                    store.openProgress()
                }
            }) { session in
                CallSessionView(session: session)
                    .onChange(of: session.phase, initial: true) {
                        guard ProgressDestination.enabled else { return }
                        eveningReview = session.kind == .evening && session.phase == .review && session.finishFailure == nil
                            ? store.profile?.userId : nil
                    }
            }
        }
    }
}
