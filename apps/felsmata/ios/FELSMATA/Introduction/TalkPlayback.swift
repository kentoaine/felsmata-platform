import AVFAudio
import Foundation
import Observation

/// 吹き出しを 1 つずつ出し、声で読む。前の声が終わってから次を出す。
@MainActor @Observable
final class TalkPlayback {
    struct Voice {
        var load: (Introduction.Speech) async throws -> Data
        var play: (Data) async throws -> Void
        var stop: () -> Void
        var rest: (Duration) async -> Void
    }

    private(set) var shown: Int
    private(set) var speaking: TalkLine.ID?
    private var failures = 0
    var unavailable: Bool { failures > 0 }
    @ObservationIgnored private let voice: Voice
    @ObservationIgnored private var lines: [TalkLine] = []
    @ObservationIgnored private var speaks = false
    @ObservationIgnored private var running: Task<Void, Never>?
    @ObservationIgnored private var ahead: (id: TalkLine.ID, clip: Task<Data, Error>)?

    init(shown: Int, voice: Voice) {
        self.shown = shown
        self.voice = voice
    }

    /// `speaks` が偽なら、声を止めて文字だけで進める。取りに行くのもやめる。
    func update(_ lines: [TalkLine], speaks: Bool) {
        self.lines = lines
        if self.speaks, !speaks { pause() }
        self.speaks = speaks
        guard running == nil, shown < lines.count else { return }
        running = Task { [weak self] in await self?.run() }
    }

    func retry() {
        guard speaks, unavailable, let line = lines.prefix(shown).last(where: { $0.speech != nil }) else { return }
        pause()
        speaks = true
        failures = 0
        running = Task { [weak self] in await self?.run(retry: line) }
    }

    func pause() {
        speaks = false
        running?.cancel()
        running = nil
        speaking = nil
        forgetAhead()
        voice.stop()
    }

    func waitUntilCaughtUp() async {
        while let running { await running.value }
    }

    private func run(retry: TalkLine? = nil) async {
        if let retry, !Task.isCancelled { await read(retry) }
        while !Task.isCancelled, shown < lines.count {
            let line = lines[shown]
            shown += 1
            await read(line)
        }
        guard !Task.isCancelled else { return }
        if speaks { voice.stop() }
        speaking = nil
        running = nil
    }

    private func read(_ line: TalkLine) async {
        speaking = line.id
        if speaks, failures < 2, let speech = line.speech {
            let previousFailures = failures
            do {
                let data: Data
                if let ahead, ahead.id == line.id {
                    data = try await ahead.clip.value
                } else {
                    data = try await voice.load(speech)
                }
                try Task.checkCancellation()
                ahead = nil
                loadAhead()
                failures = 0
                try await voice.play(data)
                return
            } catch {
                guard !Task.isCancelled else { return }
                failures = previousFailures + 1
                forgetAhead()
                voice.stop()
            }
        }
        await voice.rest(line.fromAgent ? .milliseconds(900) : .milliseconds(1200))
    }

    /// 次の声を先に取り、吹き出しの間を空けない。
    private func loadAhead() {
        guard shown < lines.count, let speech = lines[shown].speech else { return }
        let load = voice.load
        ahead = (lines[shown].id, Task {
            try Task.checkCancellation()
            return try await load(speech)
        })
    }

    private func forgetAhead() {
        ahead?.clip.cancel()
        ahead = nil
    }
}

@MainActor
protocol TalkAudioSession: AnyObject {
    var category: AVAudioSession.Category { get }
    func setCategory(_ category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions) throws
    func setActive(_ active: Bool, options: AVAudioSession.SetActiveOptions) throws
}

extension AVAudioSession: TalkAudioSession {}

@MainActor
final class ClipPlayer: NSObject {
    private enum Failure: Error { case callInProgress, playback }
    private let session: TalkAudioSession
    private let inCall: @MainActor () -> Bool
    private var active = false
    private var current: (clip: AVAudioPlayer, finished: CheckedContinuation<Bool, Never>)?

    init(session: TalkAudioSession = AVAudioSession.sharedInstance(),
         inCall: @escaping @MainActor () -> Bool = { CallKitService.shared.ownsAudioSession }) {
        self.session = session
        self.inCall = inCall
    }

    func activate() throws {
        guard !inCall() else { throw Failure.callInProgress }
        guard !active else { return }
        try session.setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
        try session.setActive(true, options: [])
        active = true
    }

    /// 終わるか、止められるまで待つ。
    func play(_ data: Data) async throws {
        try Task.checkCancellation()
        let clip = try AVAudioPlayer(data: data)
        try activate()
        clip.delegate = self
        let played = await withTaskCancellationHandler {
            await withCheckedContinuation { finished in
                current = (clip, finished)
                if Task.isCancelled || !clip.play() { finish(clip, success: false) }
            }
        } onCancel: {
            Task { @MainActor in self.finish(clip, success: false) }
        }
        guard played else { throw Failure.playback }
    }

    func stop() {
        if let current { finish(current.clip, success: false) }
        guard active else { return }
        active = false
        guard session.category == .playback else { return }
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func finish(_ clip: AVAudioPlayer, success: Bool) {
        guard let playing = current, playing.clip === clip else { return }
        current = nil
        clip.stop()
        playing.finished.resume(returning: success)
    }
}

extension ClipPlayer: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in finish(player, success: flag) }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor in finish(player, success: false) }
    }
}
