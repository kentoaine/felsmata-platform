import Combine
import SwiftUI

struct FocusView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let target: FocusTarget

    @State private var total = 0
    @State private var left = 0
    @State private var running = true
    @State private var endsAt = Date.now
    @State private var sessionLog = FocusSessionLog()
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    private var task: TaskItem? { store.task(target.taskID) }
    private var sub: SubTask? { task?.subs.first { $0.id == target.subID } }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button {
                    finish(.stopped)
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("やめる")
                Spacer()
                if FocusShield.isOn {
                    guardBadge("iphone.slash", label: "SNSを制限しています")
                }
            }
            .frame(height: 44)

            Spacer()

            Image("full_focus")
                .resizable()
                .scaledToFit()
                .frame(width: 124, height: 124)
                .accessibilityHidden(true)
            Text(task?.title ?? "")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .padding(.top, 10)
            Text(sub?.title ?? "")
                .font(.system(size: 20, weight: .bold))
                .multilineTextAlignment(.center)
                .padding(.top, 6)
            if let note = task?.prepNote {
                PrepNoteView(note: note, compact: true).padding(.top, 14)
            }

            ZStack {
                Circle().stroke(Theme.surface2, lineWidth: 10)
                Circle()
                    .trim(from: 0, to: total > 0 ? CGFloat(left) / CGFloat(total) : 0)
                    .stroke(Theme.action, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .animation(.linear(duration: 0.3), value: left)
                Text(clock(left))
                    .font(.system(size: 54, weight: .bold))
                    .monospacedDigit()
            }
            .frame(width: 236, height: 236)
            .padding(.top, 24)

            Spacer()

            HStack(spacing: 28) {
                RoundButton(symbol: "xmark", label: "ここでやめる") { finish(.stopped) }
                RoundButton(symbol: running ? "pause.fill" : "play.fill", label: running ? "一時停止" : "再開",
                            size: 76, background: Theme.fill, foreground: .white) {
                    running.toggle()
                    if running {
                        sessionLog.resume()
                        endsAt = Date.now.addingTimeInterval(TimeInterval(left))
                        FocusLiveActivity.start(task: task?.title ?? "", step: sub?.title ?? "", endsAt: endsAt)
                    } else {
                        sessionLog.pause()
                        FocusLiveActivity.pause(secondsLeft: left)
                    }
                }
                RoundButton(symbol: "checkmark", label: "できた", foreground: Theme.action) { finish() }
            }
            .frame(height: 88)
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
        .screenBackground()
        .onAppear {
            let minutes = sub?.minutes ?? 0
            total = minutes * 60
            left = total
            endsAt = Date.now.addingTimeInterval(TimeInterval(total))
            sessionLog.start(taskId: target.taskID, stepId: target.subID,
                             plannedMinutes: minutes)?.send(using: store.api)
            FocusShield.start()
            FocusLiveActivity.start(task: task?.title ?? "", step: sub?.title ?? "", endsAt: endsAt)
        }
        .onReceive(NotificationCenter.default.publisher(for: .focusCompleteRequested)) { _ in finish() }
        .onDisappear {
            sessionLog.end(.stopped)?.send(using: store.api)
            FocusShield.stop()
            FocusLiveActivity.end()
        }
        .onReceive(tick) { _ in
            guard running, left > 0 else { return }
            left = max(0, Int(endsAt.timeIntervalSinceNow.rounded(.up)))
            if left == 0 { finish() }
        }
    }

    private func guardBadge(_ symbol: String, label: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(Theme.action)
            .frame(width: 36, height: 36)
            .background(Theme.action.opacity(0.14), in: Circle())
            .accessibilityLabel(label)
    }

    private func finish(_ outcome: FocusSessionLog.Outcome = .completed) {
        guard !sessionLog.hasEnded else { return }
        sessionLog.end(outcome)?.send(using: store.api)
        if outcome == .completed, sub?.done == false {
            store.toggle(sub: target.subID, in: target.taskID)
        }
        dismiss()
    }
}
