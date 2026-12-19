import Speech
import SwiftUI
import UIKit

struct WatchCaptureSettings: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var speechStatus = CapturePermissions.speechStatus
    @State private var microphoneStatus = CapturePermissions.microphoneStatus
    @State private var onDeviceAvailable = CapturePermissions.isOnDeviceJapaneseAvailable

    var body: some View {
        SettingsPage(title: "Watch の録音") {
            Section {
                LabeledContent("音声認識", value: CapturePermissions.label(for: speechStatus))
                if speechStatus == .notDetermined {
                    Button("音声認識を許可する") {
                        Task {
                            speechStatus = await CapturePermissions.requestSpeechAuthorization()
                            refreshStatus()
                            WatchLink.shared.resumePending()
                        }
                    }
                } else if speechStatus == .denied {
                    Button("iPhone の設定を開く") { openSystemSettings() }
                }

                LabeledContent("端末内の日本語認識", value: onDeviceAvailable ? "利用可能" : "利用できません")
                if !onDeviceAvailable {
                    Text("iPhone の「設定 › 一般 › キーボード › 音声入力」で日本語を有効にしてください。")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                }
            } header: {
                Text("文字起こし")
            } footer: {
                Text("Apple Watch で録った音声は外部サーバーへ送らず、この iPhone の中で文字にして消します。文字起こし後の文章だけをタスク候補の抽出に使います。")
            }
            .listRowBackground(Theme.surface2)

            Section {
                LabeledContent("iPhone のマイク", value: CapturePermissions.label(for: microphoneStatus))
                if microphoneStatus == .undetermined {
                    Button("マイクを許可する") {
                        Task {
                            _ = await CapturePermissions.requestMicrophonePermission()
                            refreshStatus()
                        }
                    }
                } else if microphoneStatus == .denied {
                    Button("iPhone の設定を開く") { openSystemSettings() }
                }
            } header: {
                Text("マイク")
            } footer: {
                Text("Apple Watch のマイクは、Watch で最初に録音を始めるときに Watch 側で許可を求めます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear { refreshStatus() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                refreshStatus()
                WatchLink.shared.resumePending()
            }
        }
    }

    private func refreshStatus() {
        speechStatus = CapturePermissions.speechStatus
        microphoneStatus = CapturePermissions.microphoneStatus
        onDeviceAvailable = CapturePermissions.isOnDeviceJapaneseAvailable
        WatchLink.shared.syncSpeechReadiness()
    }

    private func openSystemSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        openURL(url)
    }
}
