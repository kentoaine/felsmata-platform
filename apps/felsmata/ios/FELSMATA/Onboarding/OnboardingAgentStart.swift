import SwiftUI

struct OnboardingAgentStart: View {
    @Environment(Store.self) private var store
    @State private var showsConnection = false
    let finish: () -> Void
    let configure: () -> Void

    var body: some View {
        @Bindable var intake = store.intake
        VStack(spacing: 16) {
            Text("PCのAIからタスクや進め方を最大3件受け取ります。「そうです」「違います」で1件ずつ選べます。")
                .font(.body)
                .multilineTextAlignment(.center)
            PrimaryButton("AIと始める", symbol: "bubble.left.and.bubble.right") {
                showsConnection = true
            }
            .accessibilityIdentifier("onboarding-agent-connect")
            VStack(spacing: 4) {
                Button {
                    intake.presented = .paste
                } label: {
                    Label("接続せずにAIの返事を貼る", systemImage: "doc.on.clipboard")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityIdentifier("onboarding-agent-paste")
                Divider()
                Button(action: configure) {
                    Label("自分で設定する", systemImage: "slider.horizontal.3")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityIdentifier("onboarding-manual")
            }
            .font(.body.weight(.medium))
            .buttonStyle(.plain)
            .padding(8)
            .card()
            Button("AIを使わず、あとで設定する", action: finish)
                .frame(minHeight: 44)
                .accessibilityIdentifier("onboarding-later")
        }
        .sheet(item: $intake.presented) { IntakeSheet(source: $0) }
        .onChange(of: intake.receipts) { finish() }
        .sheet(isPresented: $showsConnection) { AgentIntroductionSheet(onFinish: finish) }
    }
}
