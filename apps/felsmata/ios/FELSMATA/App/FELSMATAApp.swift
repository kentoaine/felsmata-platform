import Combine
import EventKit
import SwiftUI
import UserNotifications

@main
struct FELSMATAApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase
    private let dayChanges = NotificationCenter.default.publisher(for: .NSCalendarDayChanged)

    var body: some Scene {
        WindowGroup {
            AppRoot()
                .environment(delegate.model)
                .environment(delegate.model.auth)
                .preferredColorScheme(.dark)
                .tint(Theme.action)
                .onOpenURL { delegate.model.auth.handle($0) }
                .onReceive(NotificationCenter.default.publisher(for: .EKEventStoreChanged)) { _ in
                    Task {
                        if scenePhase == .background { _ = await delegate.model.syncSchedule() }
                        else { await delegate.model.store?.calendarChanged() }
                    }
                }
                .onReceive(dayChanges) { _ in
                    if scenePhase != .background { Task { await delegate.model.refresh(.dayChanged) } }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await delegate.model.becameActive() } }
                    if phase == .background { delegate.model.requestScheduleRefresh() }
                }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    @MainActor let model = AppModel()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        FocusReminders.register()
        ScheduleRefresh.register(model)
        model.listenForCalls()
        Task { @MainActor in await model.start() }
        return true
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let request = response.notification.request
        if request.trigger is UNPushNotificationTrigger,
           let kind = CallAlert.kind(userInfo: request.content.userInfo, action: response.actionIdentifier) {
            await model.readyStore()?.startCall(kind)
            return
        }
        if request.content.categoryIdentifier == EventEnd.prefix,
           let value = request.content.userInfo["owner"] as? String, let owner = UUID(uuidString: value) {
            await model.respondToEvent(id: request.identifier, owner: owner,
                                       reply: EventEnd.Reply(rawValue: response.actionIdentifier) ?? .ignored,
                                       text: (response as? UNTextInputNotificationResponse)?.userText)
            return
        }
        guard let taskID = FocusReminders.taskID(from: response) else { return }
        await model.startFocus(on: taskID)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}

/// サインインの状態と、サインインした本人のデータ（Store）をつなぐ。
@MainActor
@Observable
final class AppModel {
    let auth: Auth
    private(set) var store: Store? {
        didSet {
            if oldValue !== store {
                oldValue?.schedulingStopped = true
                voip.reset()
                push.reset()
            }
            if oldValue?.database.owner != store?.database.owner { PlaceReader.shared.attach(store) }
            restoringStore = false
            for waiter in storeWaiters.values { waiter.resume() }
            storeWaiters.removeAll()
        }
    }
    private(set) var storeOwner: UUID?
    private let voip = DeviceRegistration(.voip)
    private let push = DeviceRegistration(.push)
    var voipRegistration: PushRegistration { voip.state }
    @ObservationIgnored private var isSigningOut = false
    @ObservationIgnored private var waitingAnswer: (id: UUID, kind: CallKind)?
    @ObservationIgnored private var waitingFocus: UUID?
    @ObservationIgnored private var storeWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]
    @ObservationIgnored private var restoringStore = true

    init(store: Store? = nil, config: AppConfig = .bundle) {
        auth = Auth(config: config)
        if let store { self.store = store }
    }

    /// PushKit は起動の処理の中で登録する。VoIP プッシュでアプリが起こされたとき、着信を CallKit に渡す相手が先に居るようにする。
    func listenForCalls() {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-sampleData") { return }
        #endif
        PlaceReader.shared.storeWhenReady = { [weak self] in await self?.readyStore() }
        let callKit = CallKitService.shared
        callKit.onVoipToken = { [weak self] token in self?.updateVoipToken(token) }
        callKit.onAnswer = { [weak self] id, kind in
            guard let self else { return }
            if let store = self.store { store.startCall(kind, callKitID: id) } else { self.waitingAnswer = (id, kind) }
        }
        callKit.onEnd = { [weak self] id in self?.store?.callEndedBySystem(id) }
        callKit.onUnanswered = { [weak self] kind, response in
            let at = Date.now
            Task { await self?.readyStore()?.recordCallOutcome(kind: kind, response: response, at: at) }
        }
        callKit.registerForIncomingCalls()
    }

    func start() async {
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-sampleData") {
            store = SampleData.store(offline: arguments.contains("-sampleOffline"))
            if !arguments.contains("-sampleLoading") { await refresh(.load) }
            if let store, let flag = arguments.firstIndex(of: "-sampleCall"), arguments.indices.contains(flag + 1) {
                store.activeCall = CallSession.sample(arguments[flag + 1], store: store)
            }
            return
        }
        #endif
        await auth.restore()
        WatchLink.shared.start()
        await openStore()
    }

    func openStore() async {
        guard case .signedIn(let user) = auth.state else {
            WatchLink.shared.attach(store: nil, owner: nil)
            storeOwner = nil
            store = nil
            return
        }
        guard let url = auth.config.apiURL, let database = try? LocalDatabase.onDevice(owner: user.id) else {
            WatchLink.shared.attach(store: nil, owner: user.id)
            storeOwner = nil
            store = nil
            return
        }
        let auth = auth
        let current = storeOwner == user.id ? store : nil
        let opened = current ?? Store(api: APIClient(baseURL: url, accessToken: { try await auth.accessToken(for: user.id) }), database: database)
        store = opened
        storeOwner = user.id
        WatchLink.shared.attach(store: opened, owner: user.id)
        if let answer = waitingAnswer {
            waitingAnswer = nil
            opened.startCall(answer.kind, callKitID: answer.id)
        }
        UIApplication.shared.registerForRemoteNotifications()
        if UIApplication.shared.applicationState == .background {
            requestScheduleRefresh()
            await registerDevice()
            return
        }
        await loadForDisplay(opened)
    }

    private func loadForDisplay(_ opened: Store) async {
        async let registration: Void = registerDevice()
        await refresh(.load)
        if let taskID = waitingFocus {
            waitingFocus = nil
            opened.startFocus(on: taskID)
        }
        await registration
        await ContextualEmbedder.requestAssets()
        try? opened.memory.reindex()
    }

    func becameActive() async {
        PlaceReader.shared.refresh()
        if let store, !store.isLoaded, !store.failed, storeOwner != nil {
            await loadForDisplay(store)
            return
        }
        async let registration: Void = registerDevice()
        await refresh(.activation)
        await registration
    }

    func refresh(_ trigger: LifecycleRefresh.Trigger) async {
        guard let store, store.isLoaded || trigger == .load else { return }
        await store.lifecycleRefresh.start(trigger) {
            if trigger == .dayChanged {
                await store.refreshDay()
            } else {
                await store.load()
            }
        }?.value
    }

    nonisolated static func shouldRefreshOnActivation(lastRefresh: Date, now: Date, calendar: Calendar = .current) -> Bool {
        !calendar.isDate(lastRefresh, inSameDayAs: now) || now.timeIntervalSince(lastRefresh) > 5 * 60
    }

    func startFocus(on taskID: UUID) async {
        if let store, store.isLoaded { store.startFocus(on: taskID) } else { waitingFocus = taskID }
    }

    func readyStore() async -> Store? {
        if store == nil, restoringStore, auth.state != .signedOut {
            let id = UUID()
            await withTaskCancellationHandler {
                await withCheckedContinuation { storeWaiters[id] = $0 }
            } onCancel: {
                Task { @MainActor in self.storeWaiters.removeValue(forKey: id)?.resume() }
            }
        }
        guard !Task.isCancelled, !isSigningOut, case .signedIn(let user) = auth.state, storeOwner == user.id else { return nil }
        return store
    }

    func signOut() async {
        guard !isSigningOut else { return }
        isSigningOut = true
        defer { isSigningOut = false }
        store?.schedulingStopped = true
        ScheduleRefresh.cancel()
        UIApplication.shared.unregisterForRemoteNotifications()
        PlaceReader.shared.attach(nil)
        WatchLink.shared.attach(store: nil, owner: nil, signingOut: true)
        await push.update(nil, store: store, environment: auth.config.pushEnvironment)?.value
        await voip.wait()
        _ = await store?.callScheduleWrite?.value
        if let store {
            do { try await EventEnd.cancelPending(database: store.database) }
            catch { Store.logger.error("event_cancel_failed") }
        }
        try? await store?.api.delete("/v1/calls/schedule")
        await auth.signOut()
        storeOwner = nil
        store = nil
    }

    @discardableResult
    func updateVoipToken(_ token: String?) -> Task<Void, Never>? {
        guard !isSigningOut else { return nil }
        return voip.update(token, store: store, environment: auth.config.pushEnvironment)
    }

    @discardableResult
    func updatePushToken(_ token: String) -> Task<Void, Never>? {
        guard !isSigningOut else { return nil }
        return push.update(token, store: store, environment: auth.config.pushEnvironment)
    }

    func registerDevice(serverDevice: Bool? = nil) async {
        guard !isSigningOut else { return }
        let environment = auth.config.pushEnvironment
        let incoming = voip.register(store: store, environment: environment, serverDevice: serverDevice)
        let sync = push.register(store: store, environment: environment)
        await incoming?.value
        await sync?.value
    }

    func confirmVoipRegistration(device: Bool, after registration: PushRegistration) {
        if !device, case .registered = registration, voipRegistration == registration { voip.reset() }
    }
}

@MainActor
final class LifecycleRefresh {
    enum Trigger { case load, activation, dayChanged }

    private var inFlight: Task<Void, Never>?
    private var lastRefresh = Date.distantPast

    func start(_ trigger: Trigger, now: Date = .now, operation: @escaping @MainActor () async -> Void) -> Task<Void, Never>? {
        if let inFlight { return inFlight }
        switch trigger {
        case .dayChanged where Calendar.current.isDate(lastRefresh, inSameDayAs: now): return nil
        case .activation where !AppModel.shouldRefreshOnActivation(lastRefresh: lastRefresh, now: now): return nil
        default: break
        }
        lastRefresh = now
        let task = Task {
            await operation()
            inFlight = nil
        }
        inFlight = task
        return task
    }
}

struct AppRoot: View {
    @Environment(AppModel.self) private var model
    @Environment(Auth.self) private var auth

    var body: some View {
        Group {
            if let store = model.store {
                Group {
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
                        RootView()
                    }
                }
                .environment(store)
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

    var body: some View {
        @Bindable var store = store
        TabView(selection: $store.tab) {
            HomeView()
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
        .fullScreenCover(item: $store.focus) { target in
            FocusView(target: target)
        }
        .sheet(isPresented: $store.showsSettings) {
            SettingsView()
        }
        .sheet(isPresented: $store.showsAIIntroduction, onDismiss: {
            if startAfterIntroduction {
                startAfterIntroduction = false
                store.startCall()
            }
        }) {
            NavigationStack { AIConsentSettings { startAfterIntroduction = true } }
        }
        .background {
            Color.clear.fullScreenCover(item: $store.activeCall) { session in
                CallSessionView(session: session)
            }
        }
    }
}
