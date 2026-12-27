import AVFAudio
import SwiftUI

/// フクロウ猫と相手の AI の会話。利用者は、基礎情報に ✓ か ✗ を付け、違う用件を見送る。
struct TalkView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage("introduction.muted") private var muted = false
    @State private var playback: TalkPlayback
    @State private var position = ScrollPosition()
    @State private var calling = false
    let talk: IntroductionTalk
    let introduction: Introduction
    let active: Bool
    let finish: (_ calling: Bool) -> Void

    init(talk: IntroductionTalk, introduction: Introduction, shown: Int, active: Bool, api: APIClient, finish: @escaping (Bool) -> Void) {
        self.talk = talk
        self.introduction = introduction
        self.active = active
        self.finish = finish
        let player = ClipPlayer()
        _playback = State(initialValue: TalkPlayback(shown: shown, voice: .init(
            load: { try await api.speech($0, in: introduction.id) },
            play: { try await player.play($0) },
            stop: { player.stop() },
            rest: { try? await Task.sleep(for: $0) }
        )))
    }

    private var lines: [TalkLine] { introduction.lines }
    private var caughtUp: Bool { playback.shown >= lines.count && playback.speaking == nil }
    private var finished: Bool { caughtUp && !introduction.awaitsAgent && talk.unanswered == 0 }
    private var speaks: Bool { introduction.speechEnabled && !muted }
    private var needsRetry: Bool { speaks && playback.unavailable }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                ForEach(lines.prefix(playback.shown)) { line in
                    TalkBubble(line: line, kind: introduction.client, source: introduction.sourceLabel,
                               speaking: speaks && !playback.unavailable && playback.speaking == line.id, choices: talk.choices,
                               canAnswer: talk.allowed) { item, accept in talk.answer([item], accept: accept) }
                        .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
                if caughtUp, introduction.awaitsAgent { TypingBubble(kind: introduction.client) }
                if finished { TalkResult(introduction: introduction, talk: talk) }
                if let trouble = talk.trouble { TalkTrouble(trouble: trouble) { Task { await talk.refresh() } } }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 20)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: playback.shown)
        }
        // 下端にいるときだけ新しい発言を追う。さかのぼって答えている間に、押すところを動かさない。
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
        .scrollPosition($position)
        .onChange(of: finished) {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { position.scrollTo(edge: .bottom) }
        }
        .safeAreaInset(edge: .bottom) { actions }
        .screenBackground()
        .toolbar {
            if introduction.speechEnabled {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        if needsRetry { playback.retry() } else { muted.toggle() }
                    } label: {
                        Image(systemName: needsRetry ? "speaker.badge.exclamationmark.fill" : muted ? "speaker.slash.fill" : "speaker.wave.2.fill")
                    }
                    .accessibilityLabel(needsRetry ? "声をもう一度取得" : muted ? "声を出す" : "声を消す")
                    .disabled(!active)
                    .accessibilityIdentifier("introduction-mute")
                }
            }
        }
        .onChange(of: Feed(lines: lines, speaks: speaks, active: active), initial: true) { _, feed in
            if feed.active { playback.update(feed.lines, speaks: feed.speaks) } else { playback.pause() }
        }
        .onChange(of: playback.shown) { _, shown in talk.saw(shown) }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { interrupted in
            let kind = (interrupted.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            if kind == .ended, active { playback.update(lines, speaks: speaks) } else { playback.pause() }
        }
        .onDisappear { playback.pause() }
        .task(id: calling) {
            guard calling else { return }
            let ready = await talk.acceptRest()
            guard !Task.isCancelled else { return }
            calling = false
            if ready { finish(true) }
        }
    }

    private struct Feed: Equatable {
        let lines: [TalkLine]
        let speaks: Bool
        let active: Bool
    }

    @ViewBuilder private var actions: some View {
        if caughtUp, !introduction.awaitsAgent {
            let candidates = talk.candidates.count
            VStack(spacing: 8) {
                if talk.unanswered > 0 {
                    Button { talk.answer(introduction.pending, accept: true) } label: {
                        ReplyLabel("残りをぜんぶ反映　\(talk.unanswered)", symbol: "checkmark.circle")
                    }
                    .buttonStyle(.plain)
                    .dimmedWhenDisabled(!talk.allowed)
                    .accessibilityIdentifier("introduction-accept-rest")
                }
                if candidates > 0 {
                    PrimaryButton((talk.unanswered > 0 ? "反映して、" : "") + "通話で確かめる　\(candidates)", symbol: "phone.fill") { calling = true }
                        .dimmedWhenDisabled(!talk.allowed || !talk.choices.isEmpty || calling)
                        .accessibilityIdentifier("introduction-call")
                    if finished {
                        Button("あとで") { finish(false) }
                            .frame(minHeight: 44)
                            .dimmedWhenDisabled(!talk.choices.isEmpty || calling)
                            .accessibilityIdentifier("introduction-finish")
                    }
                } else if finished {
                    PrimaryButton("完了", symbol: "checkmark") { finish(false) }
                        .dimmedWhenDisabled(!talk.choices.isEmpty)
                        .accessibilityIdentifier("introduction-finish")
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(Theme.bg)
        }
    }
}

private struct TalkResult: View {
    let introduction: Introduction
    let talk: IntroductionTalk

    var body: some View {
        let facts = introduction.turns.filter { $0.question != .tasks }.flatMap(\.items).count { talk.choices[$0.id] ?? $0.answer.kept }
        let candidates = talk.candidates.count
        VStack(spacing: 12) {
            Image("face_happy").resizable().scaledToFit().frame(height: 104).accessibilityHidden(true)
            HStack(spacing: 24) {
                total(facts, "このiPhoneに", symbol: "iphone")
                if candidates > 0 { total(candidates, "候補", symbol: "tray") }
            }
            if facts > 0, talk.sharesFacts {
                Label("通話のとき、AIにも渡します", systemImage: "phone.arrow.up.right")
                    .font(.footnote).foregroundStyle(Theme.text2)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(20)
        .card()
    }

    private func total(_ count: Int, _ label: String, symbol: String) -> some View {
        VStack(spacing: 4) {
            Text("\(count)").font(.title.bold()).monospacedDigit()
            Label(label, systemImage: symbol).font(.footnote).foregroundStyle(Theme.text2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label)\(count)件")
    }
}

struct TalkTrouble: View {
    let trouble: IntroductionTalk.Trouble
    var retry: (() -> Void)?

    var body: some View {
        VStack(spacing: 8) {
            Label(trouble.message, systemImage: "exclamationmark.circle")
                .font(.subheadline).foregroundStyle(Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
            if let retry, trouble != .refused, trouble != .expired {
                Button("もう一度確かめる", systemImage: "arrow.clockwise", action: retry).frame(minHeight: 44)
            }
        }
        .accessibilityIdentifier("introduction-trouble")
    }
}

private extension IntroductionTalk.Trouble {
    var message: String {
        switch self {
        case .refused: "AIの利用の同意か、サインインを確認してください。"
        case .expired: "この会話は期限が切れました。反映した分は残っています。"
        case .crowded: "短いあいだに何度も試しました。少し時間をおいてください。"
        case .interrupted: "通信が途切れました。"
        case .unreadable: "返事を読めませんでした。"
        case .notKept: "このiPhoneに残せませんでした。空き容量を確認してください。"
        }
    }
}
