import SwiftUI

struct CallView: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    private func callTime(_ date: Date) -> String {
        let calendar = Timestamp.localCalendar
        let day = calendar.isDate(date, inSameDayAs: store.sources.now())
            ? "今日" : "\(calendar.component(.month, from: date))/\(calendar.component(.day, from: date))"
        return "\(day) \(ClockTime.text(date))"
    }

    var body: some View {
        GeometryReader { frame in
            ScrollView {
                VStack(spacing: 16) {
                    HStack {
                        QuietTodayButton()
                        Spacer(minLength: 4)
                        SettingsButton()
                    }
                    Spacer(minLength: 0)
                    BubbleText(text: store.callQuestion == nil ? "頭の中を話す" : HomeCopy.questionCall)
                    Image("face_neutral")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 210, height: 210)
                        .background(Theme.glow.frame(width: 340, height: 340).allowsHitTesting(false))
                        .accessibilityHidden(true)
                    RoundButton(symbol: "phone.fill", label: "通話を始める", size: 84,
                                background: Theme.fill, foreground: .white) {
                        store.startCall()
                    }
                    .padding(.vertical, 12)
                    if let last = store.recentCalls.first(where: { $0.endedAt != nil }) {
                        Label("前回　\(callTime(last.startedAt))", systemImage: "clock")
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Theme.text2)
                    }
                    reviews(store.confirmations)
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .controlSize(.large)
                    CallPromptNotice(canRead: scenePhase == .active && store.tab == .call)
                    CallSyncFailure()
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
                .frame(minHeight: frame.size.height)
            }
            .scrollIndicators(.hidden)
        }
        .screenBackground()
    }

    @ViewBuilder private func reviews(_ queue: ConfirmationQueue) -> some View {
        if let record = queue.unsent.first {
            let detail = "\(callTime(record.at))の文字起こしを再送"
            VStack(spacing: 4) {
                Button("まとめ直す　\(queue.unsent.count)件", systemImage: "arrow.clockwise") {
                    store.resumeCall(record)
                }
                .tint(Theme.caution)
                .accessibilityValue(detail)
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .accessibilityHidden(true)
            }
        }
        if queue.callItemCount > 0 {
            Button("未確認　\(queue.callItemCount)件", systemImage: "checklist", action: store.openConfirmations)
                .tint(Theme.blue)
                .accessibilityHint("ホームの確認を開く")
        }
    }
}
