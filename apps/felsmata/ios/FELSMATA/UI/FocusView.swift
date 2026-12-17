import Combine
import SwiftUI
import UserNotifications

struct FocusView: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var now = Date.now
    @State private var previewOffset: TimeInterval = 0
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    private var clockNow: Date { Date.now.addingTimeInterval(previewOffset) }

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                if let session = store.focusTracker.session {
                    VStack(spacing: 16) {
                        header(session)
                        Spacer(minLength: 0)
                        Image(character(session.phase))
                            .resizable().scaledToFit()
                            .frame(width: 120, height: 120)
                            .accessibilityHidden(true)
                        titles(session)
                        if session.phase != .completed { dial(session) }
                        Spacer(minLength: 8)
                        if store.focusTracker.recordingLost {
                            Text("保存できない集中の記録がありました").font(.footnote).foregroundStyle(Theme.text2)
                        }
                        if store.focusTracker.deliveryFailed {
                            Button("集中の記録を再送") { store.focusTracker.flush() }
                                .frame(minHeight: 44)
                        }
                        controls(session)
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 16)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
                }
            }
        }
        .screenBackground()
        .onReceive(tick) { _ in
            now = clockNow
            store.handleFocus(.tick, at: now)
        }
    }

    private func header(_ session: FocusSessionLog.Session) -> some View {
        HStack {
            Button { send(.stop) } label: {
                Image(systemName: "chevron.left").frame(width: 44, height: 44)
            }
            .accessibilityLabel("閉じる")
            .disabled(store.savingFocusAction)
            Spacer()
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-sampleData"), let deadline = session.deadline {
                Button("終了時点へ") {
                    previewOffset = deadline.timeIntervalSinceNow
                    now = deadline
                    store.handleFocus(.tick, at: deadline)
                }
                .font(.footnote).frame(minHeight: 44)
            }
            #endif
            if session.phase == .working && store.database.owner != nil && FocusShield.isOn {
                Image(systemName: "iphone.slash")
                    .foregroundStyle(Theme.action)
                    .frame(width: 44, height: 44)
                    .accessibilityLabel("アプリを制限しています")
            }
        }
        .foregroundStyle(Theme.text2)
    }

    private func character(_ phase: FocusSessionLog.Phase) -> String {
        switch phase {
        case .completed: store.focusTracker.session?.needsActionSave == false ? "full_cheer" : "full_think"
        case .resting: "full_sleep"
        case .focusEnded, .breakEnded, .paused: "full_neutral"
        case .working: "full_focus"
        }
    }

    private func titles(_ session: FocusSessionLog.Session) -> some View {
        let titles = store.focusTitles
        return VStack(spacing: 8) {
            Text(titles?.task ?? "")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text2)
            Text(titles?.action ?? "")
                .font(.title3.bold())
            switch session.phase {
            case .resting: Text("休憩中").foregroundStyle(Theme.action)
            case .paused: Text("一時停止中").foregroundStyle(Theme.text2)
            case .focusEnded: Text(TaskCopy.timerEnded).foregroundStyle(Theme.action)
            case .breakEnded: Text(TaskCopy.breakEnded).foregroundStyle(Theme.action)
            case .completed where !session.needsActionSave:
                Label("できた", systemImage: "checkmark.circle.fill").foregroundStyle(Theme.action)
            default: EmptyView()
            }
        }
        .multilineTextAlignment(.center)
    }

    private func dial(_ session: FocusSessionLog.Session) -> some View {
        let left = session.remaining(at: now)
        let rest = session.phase == .resting || session.phase == .breakEnded
        let total = rest ? FocusSessionLog.breakSeconds : FocusSessionLog.focusSeconds
        return ZStack {
            Circle().stroke(Theme.surface2, lineWidth: 10)
            Circle()
                .trim(from: 0, to: CGFloat(left) / total)
                .stroke(rest ? Theme.lavender : Theme.action, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(reduceMotion ? nil : .linear(duration: 0.3), value: left)
            Text(clock(left))
                .font(.system(size: 54, weight: .bold)).monospacedDigit()
                .accessibilityLabel("残り\(left / 60)分\(left % 60)秒")
        }
        .frame(width: 220, height: 220)
        .padding(.vertical, 8)
    }

    @ViewBuilder
    private func controls(_ session: FocusSessionLog.Session) -> some View {
        switch session.phase {
        case .working, .paused:
            HStack(spacing: 24) {
                RoundButton(symbol: "xmark", label: TaskCopy.stop) { send(.stop) }
                let paused = session.phase == .paused
                RoundButton(symbol: paused ? "play.fill" : "pause.fill", label: paused ? "再開" : "一時停止",
                            size: 72, background: Theme.fill, foreground: .white) {
                    send(paused ? .resume : .pause)
                }
                RoundButton(symbol: "checkmark", label: "できた", foreground: Theme.action) { send(.done) }
            }
        case .focusEnded:
            primary(TaskCopy.takeBreak, symbol: "cup.and.saucer") { send(.takeBreak) }
            finish(TaskCopy.finish)
        case .resting:
            if store.database.owner != nil { BreakNotificationAccess() }
            finish(TaskCopy.stop)
        case .breakEnded:
            primary(TaskCopy.resume, symbol: "play.fill") { send(.continueFocus) }
            finish(TaskCopy.stop)
        case .completed:
            if store.savingFocusAction {
                ProgressView()
            } else if session.needsActionSave {
                Text("完了を保存できませんでした").foregroundStyle(Theme.text2)
                primary("もう一度保存", symbol: "arrow.clockwise") { store.saveFocusedAction() }
                finish("保存せずに閉じる")
            } else {
                if let next = store.nextAction {
                    Text(next.action.title).multilineTextAlignment(.center)
                    primary(TaskCopy.continueAction, symbol: "arrow.right") {
                        store.startFocus(on: next.task.id, nodeID: next.action.id, now: clockNow)
                        now = clockNow
                    }
                } else if store.isLoaded && !store.openTasks.isEmpty {
                    primary("行動を選ぶ", symbol: "checklist") {
                        send(.stop)
                        store.tab = .tasks
                    }
                }
                finish(TaskCopy.finish)
            }
        }
    }

    private func primary(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.headline)
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        }
    }

    private func finish(_ title: String) -> some View {
        Button(title) { send(.stop) }
            .font(.headline)
            .foregroundStyle(Theme.text2)
            .frame(minHeight: 44)
    }

    private func send(_ event: FocusSessionLog.Event) {
        now = clockNow
        store.handleFocus(event, at: now)
    }
}

private struct BreakNotificationAccess: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var authorization: UNAuthorizationStatus?

    var body: some View {
        VStack {
            if authorization == .notDetermined {
                Button("休憩の終了を通知する") {
                    Task {
                        if await FocusReminders.requestAccess() { store.restoreFocus() }
                        await refresh()
                    }
                }
                .frame(minHeight: 44)
            } else if authorization == .denied, let settings = URL(string: UIApplication.openNotificationSettingsURLString) {
                Link("通知をオンにする", destination: settings)
                    .frame(minHeight: 44)
            }
        }
        .font(.subheadline.weight(.semibold))
        .task(id: scenePhase) {
            if scenePhase == .active { await refresh() }
        }
    }

    private func refresh() async {
        authorization = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }
}
