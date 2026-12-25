import Combine
import SwiftUI

struct CallView: View {
    @Environment(Store.self) private var store

    private var lastCallText: String? {
        guard let call = store.lastCall, call.endedAt != nil else { return nil }
        let calendar = Calendar.current
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: call.startedAt)
        let day = calendar.isDateInToday(call.startedAt) ? "今日" : "\(parts.month ?? 0)/\(parts.day ?? 0)"
        return String(format: "%@ %d:%02d", day, parts.hour ?? 0, parts.minute ?? 0)
    }

    var body: some View {
        VStack(spacing: 36) {
            Spacer()
            BubbleText(text: store.callQuestion == nil ? HomeCopy.openCall : HomeCopy.questionCall)
                .padding(.bottom, -24)
            Image("face_neutral")
                .resizable()
                .scaledToFit()
                .frame(width: 210, height: 210)
                .background(Theme.glow.frame(width: 340, height: 340))
                .accessibilityHidden(true)
            Button {
                store.startCall()
            } label: {
                Image(systemName: "phone.fill")
                    .font(.system(size: 32))
                    .foregroundStyle(.white)
                    .frame(width: 84, height: 84)
                    .background(Theme.fill, in: Circle())
            }
            .accessibilityLabel("通話を始める")
            Label(lastCallText ?? "—", systemImage: "clock")
                .font(.system(size: 13, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.text3)
                .opacity(lastCallText == nil ? 0 : 1)
            if let waiting = store.unfinishedCalls.first {
                Button {
                    store.resumeCall(waiting)
                } label: {
                    Label("\(store.unfinishedCalls.count)", systemImage: "arrow.clockwise")
                        .font(.system(size: 14, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(Theme.caution)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 44)
                        .background(Theme.caution.opacity(0.16), in: Capsule())
                }
                .accessibilityLabel("まとめていない通話 \(store.unfinishedCalls.count)件をやり直す")
            }
            if let pending = store.pendingReviews.first {
                let count = store.pendingReviews.reduce(0) { $0 + $1.items.count }
                Button {
                    store.resumeReview(pending)
                } label: {
                    Label("\(count)", systemImage: "checklist")
                        .font(.system(size: 14, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(Theme.blue)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 44)
                        .background(Theme.blue.opacity(0.16), in: Capsule())
                }
                .accessibilityLabel("まだ確かめていない項目 \(count)件を確かめる")
            }
            Spacer()
        }
        .frame(maxWidth: .infinity)
        .screenBackground()
        .overlay(alignment: .topTrailing) {
            SettingsButton().padding(.trailing, 20)
        }
    }
}

struct CallSessionView: View {
    @Environment(Store.self) private var store
    @Bindable var session: CallSession
    @State private var kindSpecs: [TaskKindDTO] = []
    @State private var feedbackFailed = false
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        Group {
            switch session.phase {
            case .connecting, .talking: talking
            case .wrappingUp: waiting
            case .review:
                if session.decomposeFailedCount > 0 {
                    appliedReview
                } else if let reason = session.finishFailure {
                    CallUnsavedView(session: session, reason: reason)
                } else {
                    review
                }
            case .failed: failed
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
        .screenBackground()
        .task(id: session.items.contains(where: \.isWorkStyle)) {
            guard session.items.contains(where: \.isWorkStyle), kindSpecs.isEmpty else { return }
            kindSpecs = await store.taskKinds() ?? []
        }
    }

    private var status: (text: String, symbol: String) {
        if session.phase == .connecting { return ("つないでいます", "antenna.radiowaves.left.and.right") }
        return session.aiTalking ? ("話しています", "waveform") : ("聞いています", "ear")
    }

    private var talking: some View {
        VStack(spacing: 0) {
            HStack(spacing: 16) {
                Text(clock(session.seconds))
                if let count = store.plan?.remainingToday(in: store.tasks) {
                    Label(TaskCopy.remaining(count), systemImage: "checklist")
                        .accessibilityLabel("今日の行動、\(TaskCopy.remaining(count))")
                }
            }
            .font(.system(size: 17, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(Theme.text2)
            .padding(.top, 12)

            Image(session.aiTalking ? "face_smile" : "face_neutral")
                .resizable()
                .scaledToFit()
                .frame(width: 170, height: 170)
                .padding(15)
                .overlay(Circle().stroke(Theme.spectrum, lineWidth: 2).opacity(session.aiTalking ? 1 : 0))
                .overlay(Circle().stroke(Theme.line).opacity(session.aiTalking ? 0 : 1))
                .animation(.easeOut(duration: 0.3), value: session.aiTalking)
                .padding(.top, 26)
                .accessibilityHidden(true)

            Label(status.text, systemImage: status.symbol)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(session.aiTalking ? Theme.action : Theme.text3)
                .padding(.top, 14)

            CallCaptions(lines: session.lines)
                .padding(.vertical, 8)

            HStack(spacing: 8) {
                ForEach(Array(session.caught.enumerated()), id: \.offset) { _, group in
                    Image(systemName: group.symbol)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(group.color)
                        .frame(width: 34, height: 34)
                        .background(group.color.opacity(0.16), in: Circle())
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .frame(height: 34)
            .padding(.bottom, 20)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("拾った項目 \(session.caught.count)件")

            HStack(spacing: 30) {
                RoundButton(symbol: session.micOn ? "mic.fill" : "mic.slash.fill", label: "マイク",
                            foreground: session.micOn ? Theme.text2 : Theme.text3) { session.toggleMic() }
                RoundButton(symbol: "phone.down.fill", label: "通話を終える", size: 76,
                            background: Theme.caution, foreground: .white) {
                    Task { await session.hangUp() }
                }
                RoundButton(symbol: session.speakerOn ? "speaker.wave.2.fill" : "speaker.fill", label: "スピーカー",
                            foreground: session.speakerOn ? Theme.text2 : Theme.text3) { session.toggleSpeaker() }
            }
            .frame(height: 88)
        }
        .onReceive(tick) { _ in
            if session.phase == .talking { session.seconds += 1 }
        }
    }

    private var waiting: some View {
        VStack(spacing: 18) {
            Spacer()
            Image("face_think")
                .resizable()
                .scaledToFit()
                .frame(width: 150, height: 150)
                .accessibilityHidden(true)
            ProgressView().tint(Theme.action)
            Text("まとめています")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.text2)
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    private var failed: some View {
        VStack(spacing: 18) {
            Spacer()
            BubbleText(text: "つながらなかった。あとでもう一度。")
            Image("face_sad")
                .resizable()
                .scaledToFit()
                .frame(width: 170, height: 170)
                .accessibilityHidden(true)
            if let failure = session.startFailure {
                VStack(spacing: 4) {
                    if let message = failure.reason.userMessage {
                        Text(message)
                            .font(.subheadline)
                            .foregroundStyle(Theme.text2)
                    }
                    Text(verbatim: failure.reason.diagnosticCode)
                        .font(.caption.monospaced())
                        .foregroundStyle(Theme.text2)
                        .accessibilityLabel("診断コード \(failure.reason.diagnosticCode)")
                }
                .multilineTextAlignment(.center)
            }
            Spacer()
            RoundButton(symbol: "xmark", label: "閉じる") { store.activeCall = nil }
                .frame(height: 88)
        }
        .frame(maxWidth: .infinity)
    }

    private var review: some View {
        let canApply = session.items.contains(where: \.canApply)
        return VStack(alignment: .leading, spacing: 0) {
            Text(session.items.isEmpty ? "おつかれさま" : canApply ? "反映する？" : "通話の確認")
                .font(.system(size: 24, weight: .bold))
                .padding(.top, 20)
                .padding(.bottom, 12)

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let feedback = store.callFeedback, feedback.sessionID == session.id {
                        let marked = feedback.outcome.response == .badTime
                        Button {
                            do {
                                try store.markBadTime(sessionID: session.id)
                                feedbackFailed = false
                            } catch { feedbackFailed = true }
                        } label: {
                            Label(marked ? "記録しました" : "いまは良くなかった", systemImage: marked ? "checkmark.circle" : "phone.down")
                                .frame(minHeight: 44)
                        }
                        .disabled(marked)
                        if feedbackFailed { Text("保存できませんでした").font(.footnote) }
                    }
                    ForEach(ReviewGroup.allCases, id: \.self) { group in
                        let belongs = { (item: ReviewItem) in
                            item.group == group && !item.isWorkStyle && item.callRule == nil && !item.isPlacement
                        }
                        if session.items.contains(where: belongs) {
                            reviewSection(group.rawValue, symbol: group.symbol, color: group.color, belongs: belongs)
                        }
                    }
                    if session.items.contains(where: \.isWorkStyle) {
                        reviewSection("進め方", symbol: "slider.horizontal.3", color: Theme.blue, belongs: \.isWorkStyle)
                    }
                    if session.items.contains(where: \.isPlacement) {
                        reviewSection("作業を置かない", symbol: "calendar.badge.minus", color: Theme.blue, belongs: \.isPlacement)
                    }
                    if session.items.contains(where: { $0.callRule != nil }) {
                        reviewSection("電話", symbol: "phone", color: Theme.blue) { $0.callRule != nil }
                    }
                }
            }
            .scrollIndicators(.hidden)

            if let reason = session.applyFailure ?? session.degradedNote {
                Text(verbatim: reason)
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.text2)
                    .padding(.bottom, 16)
                    .accessibilityLabel("理由 \(reason)")
            }

            let count = session.items.filter { $0.canApply && $0.on }.count
            if canApply {
                reviewButton(session.selectionLocked ? "もう一度保存" : "\(count)", symbol: "checkmark") {
                    Task {
                        guard await session.apply(), session.decomposeFailedCount == 0 else { return }
                        showTasks()
                    }
                }
                .dimmedWhenDisabled(count == 0)
                .accessibilityLabel(session.selectionLocked ? "もう一度保存" : "\(count)件を反映")
            }

            Button(!canApply || session.selectionLocked ? "閉じる" : "しない") {
                store.activeCall = nil
                Task { await session.skipAll() }
            }
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .disabled(session.isApplying)
    }

    private var appliedReview: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("反映しました")
                .font(.system(size: 24, weight: .bold))
                .padding(.top, 24)
            Text(TaskCopy.failedTasks(session.decomposeFailedCount))
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
            Spacer()
            reviewButton("タスクを見る", symbol: "checklist", action: showTasks)
        }
    }

    private func showTasks() {
        guard store.activeCall === session else { return }
        store.tab = .tasks
        store.activeCall = nil
    }

    private func reviewButton(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.system(size: 16, weight: .bold))
                .monospacedDigit()
                .frame(maxWidth: .infinity, minHeight: 54)
                .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        }
        .buttonStyle(.plain)
    }

    private func reviewSection(_ title: String, symbol: String, color: Color, belongs: @escaping (ReviewItem) -> Bool) -> some View {
        let firstID = session.items.first(where: belongs)?.id
        return VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: symbol)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(color)
            VStack(spacing: 0) {
                ForEach($session.items) { $item in
                    if belongs(item) {
                        if item.id != firstID { Divider().overlay(Theme.line) }
                        Toggle(isOn: $item.on) {
                            VStack(alignment: .leading, spacing: 2) {
                                if let weight = item.weight {
                                    WorkStyleRow(weight: weight, title: item.title, specs: kindSpecs)
                                } else if let change = item.memoryChange {
                                    MemoryChangeRow(change: change, title: item.title)
                                } else if item.isPlacement {
                                    Label(item.title, systemImage: item.placementSymbol)
                                        .font(.subheadline.weight(.semibold)).monospacedDigit()
                                        .accessibilityLabel("作業を置かない、\(item.title)")
                                } else if item.isRest, let rest = item.localBlock {
                                    Label(item.title, systemImage: "cup.and.saucer.fill")
                                        .font(.subheadline.weight(.semibold)).monospacedDigit()
                                        .accessibilityLabel("\(rest.name) \(item.title)")
                                } else if let rule = item.callRule {
                                    Label(item.title, systemImage: rule.symbol)
                                        .font(.system(size: 15, weight: .semibold)).monospacedDigit()
                                } else {
                                    Text(item.title).font(.subheadline.weight(.semibold))
                                }
                                if !item.note.isEmpty {
                                    Text(item.note)
                                        .font(.caption.weight(.semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(Theme.text2)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        .tint(Theme.fill)
                        .disabled(session.selectionLocked || !item.canApply)
                        .frame(minHeight: 56)
                        if let pause = Binding($item.pause) {
                            CallProgressPauseRow(pause: pause)
                                .disabled(session.selectionLocked || !item.on)
                                .onReceive(tick) { _ in session.refreshPauseOption() }
                        }
                    }
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, 10)
            .card()
        }
    }
}
