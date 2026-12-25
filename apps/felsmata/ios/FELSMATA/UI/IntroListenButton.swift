import AVFAudio
import Combine
import SwiftUI

struct IntroListenButton: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    let introductionID: UUID
    let topic: String?
    @State private var player: AVAudioPlayer?
    @State private var listener: IntroClipListener?
    @State private var playback: UUID?
    @State private var failed = false

    private var owner: UUID? {
        guard scenePhase == .active, store.activeCall == nil, !store.schedulingStopped,
              let profile = store.profile, profile.allowsAdditionalAI,
              store.database.owner == nil || store.database.owner == profile.userId else { return nil }
        return profile.userId
    }

    var body: some View {
        VStack(spacing: 4) {
            Button {
                if playback != nil {
                    stop()
                } else if owner != nil {
                    failed = false
                    playback = UUID()
                }
            } label: {
                Label(playback == nil ? "音声で聞く" : player == nil ? "読み込みを中止" : "再生を止める",
                      systemImage: playback == nil ? "speaker.wave.2" : "stop.fill")
                    .frame(minHeight: 44)
            }
            .buttonStyle(.borderless)
            .disabled(owner == nil)
            .accessibilityHint("この項目の定型文をElevenLabsで音声にします")
            Text(failed ? "音声を再生できません。文字で確認できます。" : "この項目の定型文だけをElevenLabsに送ります。")
                .font(.caption)
                .foregroundStyle(Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .onChange(of: owner) { stop() }
        .onChange(of: introductionID) { stop() }
        .onChange(of: topic) { stop() }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in stop() }
        .onDisappear { stop() }
        .task(id: playback) {
            guard let playback, let owner else { return }
            await play(id: playback, owner: owner)
        }
    }

    private func stop() {
        player?.stop()
        player = nil
        listener = nil
        playback = nil
    }

    private func play(id: UUID, owner: UUID) async {
        do {
            let data = try await store.api.introductionSpeech(introductionID, topic: topic)
            guard playback == id else { return }
            guard self.owner == owner, !Task.isCancelled else { stop(); return }
            let clip = try AVAudioPlayer(data: data)
            listener = IntroClipListener { success in
                guard playback == id else { return }
                failed = !success
                stop()
            }
            clip.delegate = listener
            guard clip.duration > 0, clip.duration < 30, clip.play() else { failed = true; stop(); return }
            player = clip
        } catch {
            guard playback == id else { return }
            failed = !Task.isCancelled && self.owner == owner
            stop()
        }
    }
}

private final class IntroClipListener: NSObject, AVAudioPlayerDelegate {
    let finished: @MainActor @Sendable (Bool) -> Void

    init(finished: @escaping @MainActor @Sendable (Bool) -> Void) { self.finished = finished }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [finished] in finished(flag) }
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor [finished] in finished(false) }
    }
}
