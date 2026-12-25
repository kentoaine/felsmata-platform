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
                            await WatchLink.shared.requestSpeechAccess()
                            refreshStatus()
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
            }
            .listRowBackground(Theme.surface2)

            Section {
                WatchExtractionToggle()
            } header: {
                Text("タスクの候補")
            } footer: {
                Text(SettingsCopy.watchRecording)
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
                Text("iPhone のマイクは通話に使います。録音用のマイクは、Apple Watch で初めて録音するときに許可を求めます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear { refreshStatus() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { refreshStatus() }
        }
    }

    private func refreshStatus() {
        speechStatus = CapturePermissions.speechStatus
        microphoneStatus = CapturePermissions.microphoneStatus
        onDeviceAvailable = CapturePermissions.isOnDeviceJapaneseAvailable
    }

    private func openSystemSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        openURL(url)
    }
}
