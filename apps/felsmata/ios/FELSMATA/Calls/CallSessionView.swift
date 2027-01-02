import Combine
import SwiftUI

struct CallSessionView: View {
    @Environment(Store.self) private var store
    @Bindable var session: CallSession
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        Group {
            switch session.phase {
            case .connecting, .talking:
                if let subject = session.shortCall, let content = session.shortContent {
                    shortConversation(subject, content: content)
                } else {
                    talking
                }
            case .wrappingUp: waiting
            case .review:
                if CallRemember.enabled {
                    CallRememberView(session: session)
                } else if session.decomposeFailedCount > 0 {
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
        .onReceive(tick) { _ in
            if session.phase == .talking { session.seconds += 1 }
        }
    }

    private var status: (text: String, symbol: String) {
        if session.phase == .connecting { return ("つないでいます", "antenna.radiowaves.left.and.right") }
        return session.aiTalking ? ("話しています", "waveform") : ("聞いています", "ear")
    }

    private func shortConversation(_ subject: ShortCall, content: ShortCallContent) -> some View {
        VStack(spacing: 16) {
            HStack {
                Text(subject.heading).accessibilityAddTraits(.isHeader)
                Spacer()
                Text(clock(session.seconds)).monospacedDigit()
            }
            .font(.headline)
            .foregroundStyle(Theme.text2)
            .padding(.top, 20)
            ScrollView {
                VStack(spacing: 16) {
                    Image(session.aiTalking ? "face_smile" : "face_neutral")
                        .resizable().scaledToFit()
                        .frame(width: 154, height: 154)
                        .accessibilityHidden(true)
                    Label(status.text, systemImage: status.symbol)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text2)
                    Text(content.title).font(.title.bold()).monospacedDigit()
                    if let detail = content.detail { Text(detail).font(.title3) }
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 20)
                .frame(maxWidth: .infinity)
            }
            if let target = content.target {
                PrimaryButton("始める", symbol: "play.fill") { session.beginFromCall(target) }
                    .dimmedWhenDisabled(session.phase != .talking || store.focus != nil)
                    .accessibilityIdentifier("start-in-call")
            }
            callControls
        }
        .accessibilityIdentifier("short-call")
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

            callControls
        }
    }

    private var callControls: some View {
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
            RoundButton(symbol: "xmark", label: "閉じる") { store.closeCall(session) }
                .frame(height: 88)
        }
        .frame(maxWidth: .infinity)
    }

    private var review: some View {
        let canApply = session.items.contains(where: \.canApply)
        let notice = store.unconfirmedAgreements.first { $0.id == session.callID }
        return VStack(alignment: .leading, spacing: 0) {
            Text(session.items.isEmpty && notice == nil ? "おつかれさま" : canApply ? "反映する？" : "通話の確認")
                .font(.system(size: 24, weight: .bold))
                .padding(.top, 20)
                .padding(.bottom, 12)

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let notice { UnconfirmedAgreementNotice(notice: notice) }
                    if let summary = session.eveningSummary, !summary.isEmpty {
                        Text(verbatim: summary)
                            .font(.body.weight(.medium))
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(16)
                            .card()
                            .accessibilityIdentifier("evening-summary")
                    }
                    CallTimingFeedback(session: session)
                    CallReviewChoices(session: session)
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
                let verified = session.items.contains { $0.on && $0.verifiedProposal }
                let accept = verified ? "はい、\(count)件を反映" : "\(count)"
                reviewButton(session.selectionLocked ? "もう一度保存" : accept, symbol: "checkmark") {
                    Task {
                        guard await session.apply(), session.decomposeFailedCount == 0 else { return }
                        showTasks()
                    }
                }
                .dimmedWhenDisabled(count == 0)
                .accessibilityLabel(session.selectionLocked ? "もう一度保存" : "\(count)件を反映")
            }

            Button(!canApply || session.selectionLocked ? "閉じる" : "しない") {
                guard store.activeCall === session else { return }
                store.closeCall(session)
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
}

struct CallTimingFeedback: View {
    @Environment(Store.self) private var store
    let session: CallSession
    @State private var feedbackFailed = false

    var body: some View {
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
    }
}
