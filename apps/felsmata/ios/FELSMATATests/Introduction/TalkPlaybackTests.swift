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
        var onPlay: (() -> Void)?

        var voice: TalkPlayback.Voice {
            .init(load: { speech in
                self.loaded.append(speech)
                if self.failing { throw APIClient.Failure.offline }
                return Data("\(speech)".utf8)
            }, play: { data in
                self.events.append("play")
                self.onPlay?()
                await Task.yield()
                self.events.append("end")
            }, stop: { self.events.append("stop") }, rest: { _ in self.events.append("rest") })
        }
    }

    private let lines: [TalkLine] = [
        .init(question: .role, content: .ask("1")),
        .init(question: .role, content: .item(.init(id: UUID(), text: "研究", basis: .userSaid, evidence: nil, dueOn: nil,
                                                    answer: .pending, masked: false, createdTask: nil))),
        .init(question: .blockers, content: .ask("2")),
        .init(question: .blockers, content: .unknown),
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
        #expect(recorder.events == ["play", "end", "play", "end", "play", "end", "rest"])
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
