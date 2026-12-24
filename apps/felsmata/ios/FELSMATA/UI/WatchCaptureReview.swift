import SwiftUI

struct WatchExtractionToggle: View {
    @State private var failed = false

    var body: some View {
        let link = WatchLink.shared
        Toggle("次の録音からタスク候補を自動で作る", isOn: Binding(
            get: { link.captures.automaticExtraction },
            set: { value in
                do { try link.setAutomaticExtraction(value) }
                catch { failed = true }
            }
        ))
        .tint(Theme.fill)
        .disabled(link.captures.captureGeneration == nil)
        .accessibilityHint(SettingsCopy.watchRecording)
        .alert("録音の設定を保存できませんでした", isPresented: $failed) {
            Button("閉じる", role: .cancel) {}
        }
    }
}

struct WatchCaptureReview: View {
    @Environment(\.dismiss) private var dismiss
    let id: UUID

    var body: some View {
        let link = WatchLink.shared
        let dates = [Date.now, link.captures.entry(id)?.expiresAt].compactMap { $0 }
        NavigationStack {
            TimelineView(.explicit(dates)) { timeline in
                if let review = link.captures.review(id), timeline.date < review.expiresAt {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            Label("録音日　\(review.recordedOn)（日本時間）", systemImage: "applewatch")
                                .font(.subheadline)
                                .foregroundStyle(Theme.text2)
                            Text(verbatim: review.text)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(16)
                                .card()
                            Text("タスクと締切の候補を作るため、この文章と録音日をサーバー経由で OpenAI に送ります。音声は送りません。")
                                .font(.footnote)
                                .foregroundStyle(Theme.text2)
                            PrimaryButton("この1件を送って候補を作る", symbol: "tray.and.arrow.down") {
                                link.retry(id, approved: review)
                                dismiss()
                            }
                            Text("次回から自動で候補を作るには、設定の「Watch の録音」で選べます。")
                                .font(.footnote)
                                .foregroundStyle(Theme.text2)
                        }
                        .padding(20)
                    }
                } else {
                    ContentUnavailableView("確認待ちの録音がありません", systemImage: "waveform")
                }
            }
            .screenBackground()
            .navigationTitle("Watch のメモ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button("閉じる") { dismiss() } }
            }
        }
    }
}
