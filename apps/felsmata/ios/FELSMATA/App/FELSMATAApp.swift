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
                    Task { await delegate.model.store?.calendarChanged() }
                }
                .onReceive(dayChanges) { _ in
                    Task { await delegate.model.refresh(.dayChanged) }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await delegate.model.becameActive() } }
                }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    @MainActor let model = AppModel()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        FocusReminders.register()
        model.listenForCalls()
        Task { @MainActor in await model.start() }
        return true
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let request = response.notification.request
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
            if oldValue !== store { resetVoipRegistration() }
            if oldValue?.database.owner != store?.database.owner { PlaceReader.shared.attach(store) }
            for waiter in storeWaiters { waiter.resume() }
            storeWaiters.removeAll()
        }
    }
    private(set) var storeOwner: UUID?
    private(set) var voipRegistration = VoipRegistration.unregistered
    @ObservationIgnored private var voipToken: String? {
        didSet { if oldValue != voipToken { resetVoipRegistration() } }
    }
    @ObservationIgnored private var registrationGeneration = 0
    @ObservationIgnored private var pendingRegistration: (generation: Int, task: Task<Void, Never>)?
    @ObservationIgnored private var isSigningOut = false
    @ObservationIgnored private var waitingAnswer: (id: UUID, kind: CallKind)?
    @ObservationIgnored private var waitingFocus: UUID?
    @ObservationIgnored private var storeWaiters: [CheckedContinuation<Void, Never>] = []

    init(store: Store? = nil, config: AppConfig = .bundle) {
        auth = Auth(config: config)
        self.store = store
    }

    /// PushKit は起動の処理の中で登録する。VoIP プッシュでアプリが起こされたとき、着信を CallKit に渡す相手が先に居るようにする。
    func listenForCalls() {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-sampleData") { return }
        #endif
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
        if store == nil, auth.state == .restoring {
            await withCheckedContinuation { storeWaiters.append($0) }
        }
        return store
    }

    func respondToEvent(id: String, owner: UUID, reply: EventEnd.Reply, text: String?) async {
        do {
            let opened = store?.database.owner == owner ? store : nil
            let db = try opened?.database ?? LocalDatabase.onDevice(owner: owner)
            guard try EventEnd.respond(id: id, reply: reply, text: text, database: db) else { return }
            guard let store = await readyStore(), store.database.owner == owner else { return }
            if reply == .call { store.startCall() }
            if reply == .add { await store.sendEventTasks() }
            await store.scheduleCalls(now: .now)
        } catch {
            Store.logger.error("event_reply_failed")
        }
    }

    func signOut() async {
        guard !isSigningOut else { return }
        isSigningOut = true
        defer { isSigningOut = false }
        WatchLink.shared.attach(store: nil, owner: nil, signingOut: true)
        await pendingRegistration?.task.value
        await store?.callScheduleWrite?.value
        if let store {
            do { try await EventEnd.cancelPending(database: store.database) }
            catch { Store.logger.error("event_cancel_failed") }
        }
        try? await store?.api.delete("/v1/calls/schedule")
        await auth.signOut()
        storeOwner = nil
        store = nil
    }

    private func resetVoipRegistration() {
        registrationGeneration += 1
        voipRegistration = .unregistered
    }

    @discardableResult
    func updateVoipToken(_ token: String?) -> Task<Void, Never>? {
        let previous = voipToken
        voipToken = token
        if token != nil {
            return Task { await registerDevice() }
        }
        guard let previous, let store else { return nil }
        return queueVoipRegistration(onFailure: VoipRegistration.unregisterFailed) {
            try await store.api.send("DELETE", "/v1/devices/voip", ["token": previous])
            return .unregistered
        }
    }

    func registerDevice(serverDevice: Bool? = nil) async {
        let generation = registrationGeneration
        if let pending = pendingRegistration, generation == pending.generation {
            await pending.task.value
            return
        }
        guard !isSigningOut,
              voipRegistration.shouldSend(token: voipToken, hasStore: store != nil, serverDevice: serverDevice),
              let token = voipToken, let store else { return }
        await queueVoipRegistration(onFailure: VoipRegistration.failed) {
            guard generation == self.registrationGeneration else { return .unregistered }
            try await store.api.send("PUT", "/v1/devices/voip", VoipDeviceInput(token: token, environment: self.auth.config.pushEnvironment))
            return .registered(token: token, at: .now)
        }.value
    }

    private func queueVoipRegistration(onFailure: @escaping (String) -> VoipRegistration,
                                       _ operation: @escaping @MainActor () async throws -> VoipRegistration) -> Task<Void, Never> {
        let generation = registrationGeneration
        let previous = pendingRegistration?.task
        let task = Task {
            await previous?.value
            let result: VoipRegistration
            do {
                result = try await operation()
            } catch {
                result = onFailure(APIClient.Failure.note(for: error))
            }
            if generation == registrationGeneration { voipRegistration = result }
            if generation == pendingRegistration?.generation { pendingRegistration = nil }
        }
        pendingRegistration = (generation, task)
        return task
    }

    func confirmVoipRegistration(device: Bool, after registration: VoipRegistration) {
        if !device, case .registered = registration, voipRegistration == registration {
            voipRegistration = .unregistered
        }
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
        .background {
            Color.clear.fullScreenCover(item: $store.activeCall) { session in
                CallSessionView(session: session)
            }
        }
    }
}
