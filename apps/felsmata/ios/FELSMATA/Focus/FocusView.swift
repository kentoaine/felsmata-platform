import Combine
import SwiftUI
import UserNotifications

struct FocusView: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var now = Date.now
    @State private var previewOffset: TimeInterval = 0
    @State private var showsPreparation = false
    @State private var savingProgress = false
    @State private var progressError: String?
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
                        if let notice = store.focusStartNotice {
                            Text(notice).font(.subheadline).foregroundStyle(Theme.text2)
                        }
                        if session.phase != .completed, store.focusedPreparation != nil {
                            Button(HomeCopy.prepared, systemImage: "doc.text") { showsPreparation = true }
                                .font(.subheadline.weight(.semibold))
                                .frame(minHeight: 44)
                        }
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
                            .disabled(savingProgress)
                        if session.phase == .paused || session.phase == .focusEnded || session.phase == .breakEnded,
                           let current = store.focusedAction?.checkpoint {
                            partialFinish(session, current: current)
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 16)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
                }
            }
        }
        .screenBackground()
        .sheet(isPresented: $showsPreparation) {
            if let preparation = store.focusedPreparation { PreparationSheet(preparation: preparation) }
        }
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
        let total = rest ? FocusSessionLog.breakSeconds : session.seconds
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
            PrimaryButton(TaskCopy.takeBreak, symbol: "cup.and.saucer") { send(.takeBreak) }
            HStack(spacing: 8) {
                Button { send(.done) } label: { ReplyLabel("できた", symbol: "checkmark") }
                Button { Task { await store.leaveFocus(at: clockNow) } } label: {
                    ReplyLabel(session.more == true ? TaskCopy.continueLater : TaskCopy.finish)
                }
            }
            .buttonStyle(.plain)
        case .resting:
            if store.database.owner != nil { BreakNotificationAccess() }
            finish(TaskCopy.stop)
        case .breakEnded:
            PrimaryButton(TaskCopy.resume(minutes: session.minutes), symbol: "play.fill") { send(.continueFocus) }
            finish(TaskCopy.stop)
        case .completed:
            if store.savingFocusAction {
                ProgressView()
            } else if session.needsActionSave {
                Text("完了を保存できませんでした").foregroundStyle(Theme.text2)
                PrimaryButton("もう一度保存", symbol: "arrow.clockwise") { store.saveFocusedAction() }
                finish("保存せずに閉じる")
            } else {
                if case .start(let next) = store.nowCard {
                    Text(TaskCopy.timed(next.title, minutes: next.minutes)).multilineTextAlignment(.center)
                    PrimaryButton(TaskCopy.continueAction, symbol: "arrow.right") {
                        store.startNow(next, at: clockNow)
                        now = clockNow
                    }
                } else if case .wait(let next) = store.nowCard {
                    Text("次は\(ClockTime.text(next.startDate))").monospacedDigit().foregroundStyle(Theme.text2)
                } else if store.isLoaded && !store.openTasks.isEmpty {
                    PrimaryButton("行動を選ぶ", symbol: "checklist") {
                        send(.stop)
                        store.tab = .tasks
                    }
                }
                finish(TaskCopy.finish)
            }
        }
    }

    private func finish(_ title: String) -> some View {
        Button(title) { send(.stop) }
            .font(.headline)
            .foregroundStyle(Theme.text2)
            .frame(minHeight: 44)
    }

    @ViewBuilder private func partialFinish(_ session: FocusSessionLog.Session, current: ActionCheckpoint) -> some View {
        Menu {
            CheckpointChoices(current: current) { value in
                let end = clockNow
                savingProgress = true
                progressError = nil
                Task {
                    defer { savingProgress = false }
                    do { try await store.finishPartly(session, at: end, progress: value) }
                    catch { progressError = TaskTreeEdit.message(for: error) }
                }
            }
        } label: {
            Label(savingProgress ? "保存中" : "進み具合を記録して終了", systemImage: "circle.lefthalf.filled")
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
        }
        .disabled(savingProgress)
        if let progressError {
            Text(progressError).font(.footnote).foregroundStyle(Theme.text2)
        }
    }

    private func send(_ event: FocusSessionLog.Event) {
        now = clockNow
        store.handleFocus(event, at: now)
    }
}

struct CheckpointChoices: View {
    let current: ActionCheckpoint
    let select: (ActionCheckpoint) -> Void

    var body: some View {
        ForEach(ActionCheckpoint.allCases.filter { $0 != .none }, id: \.rawValue) { value in
            Button { select(value) } label: {
                if value == current { Label(value.title, systemImage: "checkmark") }
                else { Text(value.title) }
            }
        }
        if current != .none { Button(ActionCheckpoint.none.title) { select(.none) } }
    }
}

private struct BreakNotificationAccess: View {
    @Environment(Store.self) private var store

    var body: some View {
        let access = store.reminderAccess
        VStack {
            if access.status == .notDetermined {
                Button("休憩の終了を通知する") {
                    Task { await store.updateReminderAccess(.request) }
                }
                .frame(minHeight: 44)
                .disabled(access.requesting)
            } else if access.status == .denied, let settings = URL(string: UIApplication.openNotificationSettingsURLString) {
                Link("通知をオンにする", destination: settings)
                    .frame(minHeight: 44)
            }
        }
        .font(.subheadline.weight(.semibold))
    }
}

/// 先に用意された要約と資料。
struct PreparationSheet: View {
    @Environment(\.dismiss) private var dismiss
    let preparation: Preparation

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let session = preparation.session { WorkSessionActions(session: session) }
                    Text(preparation.summary).textSelection(.enabled)
                    ForEach(preparation.links, id: \.self) { link in
                        Link(destination: link) {
                            Label(link.host() ?? link.absoluteString, systemImage: "arrow.up.right.square")
                                .frame(minHeight: 44)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .screenBackground()
            .navigationTitle("資料")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("閉じる")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
