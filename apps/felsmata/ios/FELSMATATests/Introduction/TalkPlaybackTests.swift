import AVFAudio
import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct TalkPlaybackTests {
    @MainActor
    private final class Recorder {
        var loaded: [Introduction.Speech] = []
        var events: [String] = []
        var failing = false
        var playFails = false
        var onPlay: (() -> Void)?

        var voice: TalkPlayback.Voice {
            .init(load: { speech in
                self.loaded.append(speech)
                if self.failing { throw APIClient.Failure.offline }
                return Data("\(speech)".utf8)
            }, play: { data in
                if self.playFails { throw APIClient.Failure.offline }
                self.events.append("play")
                self.onPlay?()
                await Task.yield()
                self.events.append("end")
            }, stop: { self.events.append("stop") }, rest: { _ in self.events.append("rest") })
        }
    }

    private let lines: [TalkLine] = [
        .init(question: .role, content: .ask("1")),
        .init(question: .role, content: .answers([.init(id: UUID(), text: "研究", basis: .userSaid, evidence: nil, dueOn: nil,
                                                        answer: .pending, masked: false, createdTask: nil)])),
        .init(question: .blockers, content: .ask("2")),
        .init(question: .blockers, content: .answers([])),
    ]

    @Test func playsOneVoiceAtATimeInOrder() async {
        let recorder = Recorder()
        let playback = TalkPlayback(shown: 0, voice: recorder.voice)
        playback.update(Array(lines.prefix(2)), speaks: true)
        await playback.waitUntilCaughtUp()
        playback.update(lines, speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(playback.shown == 4 && playback.speaking == nil)
        #expect(recorder.loaded == lines.compactMap(\.speech))
        #expect(recorder.events == ["play", "end", "play", "end", "stop", "play", "end", "rest", "stop"])
    }

    @Test func mutingStopsTheVoiceAndFetchesNoMore() async {
        let recorder = Recorder()
        let playback = TalkPlayback(shown: 0, voice: recorder.voice)
        recorder.onPlay = { [lines] in playback.update(lines, speaks: false) }
        playback.update(lines, speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(playback.shown == 4)
        #expect(recorder.events.count { $0 == "play" } == 1)
        #expect(recorder.events.contains("stop"))
        #expect(recorder.loaded.count <= 2)
    }

    @Test func continuesWithTextWhenTheVoiceFails() async {
        let recorder = Recorder()
        recorder.failing = true
        let playback = TalkPlayback(shown: 0, voice: recorder.voice)
        playback.update(lines, speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(playback.shown == 4)
        #expect(playback.unavailable)
        #expect(recorder.loaded.count == 2)
        #expect(!recorder.events.contains("play"))
        recorder.failing = false
        playback.retry()
        await playback.waitUntilCaughtUp()
        #expect(!playback.unavailable && playback.shown == 4 && playback.speaking == nil)
        #expect(recorder.loaded == lines.compactMap(\.speech))
        #expect(recorder.events.suffix(3) == ["play", "end", "stop"])
    }

    @Test func oneFailedClipIsRetryableEvenWhenThereAreNoMoreBubbles() async {
        let recorder = Recorder()
        recorder.failing = true
        let playback = TalkPlayback(shown: 0, voice: recorder.voice)
        playback.update([lines[0]], speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(playback.unavailable)
        recorder.failing = false
        recorder.playFails = true
        playback.retry()
        await playback.waitUntilCaughtUp()
        #expect(playback.unavailable && playback.shown == 1)
        recorder.playFails = false
        playback.retry()
        await playback.waitUntilCaughtUp()
        #expect(!playback.unavailable && playback.shown == 1)
        #expect(recorder.loaded == Array(repeating: .question(.role), count: 3))
        #expect(recorder.events.count { $0 == "play" } == 1)
    }

    @Test func aRecoveredVoiceCanBeMutedWhileItPlays() async {
        let recorder = Recorder()
        recorder.failing = true
        let playback = TalkPlayback(shown: 0, voice: recorder.voice)
        playback.update([lines[0]], speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(playback.unavailable)
        recorder.failing = false
        recorder.onPlay = { [lines] in
            #expect(!playback.unavailable)
            playback.update(lines, speaks: false)
        }
        playback.update(lines, speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(recorder.events.count { $0 == "play" } == 1)
        #expect(playback.shown == lines.count)
    }

    @Test func leavingStopsTheCurrentClipAndCancelsTheRest() async {
        let recorder = Recorder()
        let playback = TalkPlayback(shown: 0, voice: recorder.voice)
        recorder.onPlay = { playback.pause() }
        playback.update(lines, speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(playback.shown == 1 && playback.speaking == nil && !playback.unavailable)
        #expect(recorder.events.count { $0 == "play" } == 1)
        #expect(recorder.events.contains("stop"))
    }

    private final class Session: TalkAudioSession {
        var category = AVAudioSession.Category.ambient
        var mode = AVAudioSession.Mode.default
        var options: AVAudioSession.CategoryOptions = []
        var changes: [Bool] = []
        var notifications: [AVAudioSession.SetActiveOptions] = []

        func setCategory(_ category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions) {
            self.category = category
            self.mode = mode
            self.options = options
        }

        func setActive(_ active: Bool, options: AVAudioSession.SetActiveOptions) {
            changes.append(active)
            notifications.append(options)
        }
    }

    @Test func playsInSilentModeAndRestoresOtherAudioOnce() throws {
        let session = Session()
        let player = ClipPlayer(session: session, inCall: { false })
        try player.activate()
        try player.activate()
        #expect(session.category == .playback && session.mode == .spokenAudio)
        #expect(session.options == .duckOthers)
        player.stop()
        player.stop()
        #expect(session.changes == [true, false])
        #expect(session.notifications == [[], .notifyOthersOnDeactivation])
    }

    @Test func neverReconfiguresOrDeactivatesCallKitAudio() throws {
        let session = Session()
        var calling = true
        let player = ClipPlayer(session: session, inCall: { calling })
        session.category = .playAndRecord
        #expect(throws: (any Error).self) { try player.activate() }
        #expect(session.category == .playAndRecord && session.changes.isEmpty)
        calling = false
        try player.activate()
        session.category = .playAndRecord
        calling = true
        player.stop()
        #expect(session.category == .playAndRecord && session.changes == [true])
    }

    @Test func doesNotRepeatWhatWasAlreadyShown() async {
        let recorder = Recorder()
        let playback = TalkPlayback(shown: 3, voice: recorder.voice)
        playback.update(lines, speaks: true)
        await playback.waitUntilCaughtUp()
        #expect(recorder.loaded.isEmpty)
        #expect(playback.shown == 4)
    }
}
