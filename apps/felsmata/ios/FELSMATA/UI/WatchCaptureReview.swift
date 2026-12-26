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
    @Environment(\.openURL) private var openURL
    @State private var confirmsDeletion = false
    let notice: CaptureNotice

    var body: some View {
        let link = WatchLink.shared
        let dates = [Date.now, link.captures.entry(notice.id)?.expiresAt].compactMap { $0 }
        TimelineView(.explicit(dates)) { timeline in
            VStack(alignment: .leading, spacing: 10) {
                if let review = link.captures.review(notice.id), timeline.date < review.expiresAt {
                    Text("録音日　\(review.recordedOn)（日本時間）")
                        .font(.caption)
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                    Text(verbatim: review.text)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("タスクと締切の候補を作るため、この文章と録音日をサーバー経由で OpenAI に送ります。音声は送りません。")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                    ConfirmationActions(decline: "削除", accept: "この1件を送る", symbol: "paperplane") {
                        confirmsDeletion = true
                    } onAccept: {
                        link.retry(notice.id, approved: review)
                    }
                } else if !notice.needsReview {
                    Text(notice.finishedAt.formatted(.dateTime.month().day().hour().minute().second()))
                        .font(.caption)
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                    Text(notice.text).font(.subheadline)
                    ConfirmationActions(decline: "削除", accept: action, symbol: "arrow.clockwise") {
                        confirmsDeletion = true
                    } onAccept: {
                        switch notice.detail {
                        case .speechNotDetermined:
                            Task { await link.requestSpeechAccess() }
                        case .speechDenied:
                            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                        default:
                            link.retry(notice.id)
                        }
                    }
                }
            }
            .padding(16)
            .card()
        }
        .alert("この録音を削除しますか？", isPresented: $confirmsDeletion) {
            Button("キャンセル", role: .cancel) {}
            Button("削除", role: .destructive) { link.deleteRecording(notice.id) }
        }
    }

    private var action: String {
        switch notice.detail {
        case .speechNotDetermined: "音声認識を許可"
        case .speechDenied: "設定を開く"
        default: "再試行"
        }
    }
}
