import AVFAudio
import Foundation
import Observation

/// 吹き出しを 1 つずつ出し、声で読む。前の声が終わってから次を出す。
@MainActor @Observable
final class TalkPlayback {
    struct Voice {
        var load: (Introduction.Speech) async throws -> Data
        var play: (Data) async -> Void
        var stop: () -> Void
        var rest: (Duration) async -> Void
    }

    private(set) var shown: Int
    private(set) var speaking: TalkLine.ID?
    /// 続けて失敗したら、この対話では声を取りに行かない。
    private(set) var unavailable = false
    @ObservationIgnored private let voice: Voice
    @ObservationIgnored private var lines: [TalkLine] = []
    @ObservationIgnored private var speaks = false
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var running: Task<Void, Never>?
    @ObservationIgnored private var ahead: (id: TalkLine.ID, clip: Task<Data, Error>)?

    init(shown: Int, voice: Voice) {
        self.shown = shown
        self.voice = voice
    }

    /// `speaks` が偽なら、声を止めて文字だけで進める。取りに行くのもやめる。
    func update(_ lines: [TalkLine], speaks: Bool) {
        self.lines = lines
        if self.speaks, !speaks {
            forgetAhead()
            voice.stop()
        }
        self.speaks = speaks
        guard running == nil, shown < lines.count else { return }
        running = Task { [weak self] in await self?.run() }
    }

    func pause() {
        running?.cancel()
        running = nil
        speaking = nil
        forgetAhead()
        voice.stop()
    }

    func waitUntilCaughtUp() async { await running?.value }

    private func run() async {
        while !Task.isCancelled, shown < lines.count {
            let line = lines[shown]
            shown += 1
            speaking = line.id
            let clip = await clip(for: line)
            guard !Task.isCancelled else { return }
            loadAhead()
            if let clip, speaks {
                await voice.play(clip)
            } else {
                await voice.rest(line.fromAgent ? .milliseconds(900) : .milliseconds(1200))
            }
        }
        guard !Task.isCancelled else { return }
        speaking = nil
        running = nil
    }

    private func clip(for line: TalkLine) async -> Data? {
        guard speaks, !unavailable, let speech = line.speech else { return nil }
        do {
            let data: Data
            if let ahead, ahead.id == line.id {
                self.ahead = nil
                data = try await ahead.clip.value
            } else {
                data = try await voice.load(speech)
            }
            failures = 0
            return data
        } catch {
            failures += 1
            unavailable = failures >= 2
            return nil
        }
    }

    /// 次の声を先に取り、吹き出しの間を空けない。
    private func loadAhead() {
        guard speaks, !unavailable, shown < lines.count, let speech = lines[shown].speech else { return }
        let load = voice.load
        ahead = (lines[shown].id, Task { try await load(speech) })
    }

    private func forgetAhead() {
        ahead?.clip.cancel()
        ahead = nil
    }
}

@MainActor
final class ClipPlayer: NSObject {
    private var current: (clip: AVAudioPlayer, finished: CheckedContinuation<Void, Never>)?

    /// 終わるか、止められるまで待つ。
    func play(_ data: Data) async {
        stop()
        guard let clip = try? AVAudioPlayer(data: data) else { return }
        clip.delegate = self
        await withTaskCancellationHandler {
            await withCheckedContinuation { finished in
                current = (clip, finished)
                if Task.isCancelled || !clip.play() { stop() }
            }
        } onCancel: {
            Task { @MainActor in self.finish(clip) }
        }
    }

    func stop() {
        guard let (clip, finished) = current else { return }
        current = nil
        clip.stop()
        finished.resume()
    }

    private func finish(_ clip: AVAudioPlayer) {
        if current?.clip === clip { stop() }
    }
}

extension ClipPlayer: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in finish(player) }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor in finish(player) }
    }
}
