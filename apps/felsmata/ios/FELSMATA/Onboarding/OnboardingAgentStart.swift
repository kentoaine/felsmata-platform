import SwiftUI

struct OnboardingAgentStart: View {
    @Environment(Store.self) private var store
    @State private var showsConnection = false

    var body: some View {
        @Bindable var intake = store.intake
        VStack(alignment: .leading, spacing: 8) {
            Label("いつものAIから始める", systemImage: "sparkles")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            Text("Claude Code、Codex、Muse などと話した仕事の背景や期日を候補にします。計画に使うものは、あとで「タスク」で選べます。")
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
            Button {
                intake.presented = .paste
            } label: {
                Label("接続せずにAIの返事を貼る", systemImage: "doc.on.clipboard")
                    .frame(minHeight: 44)
            }
            .accessibilityIdentifier("onboarding-agent-paste")
            Divider().overlay(Theme.line)
            Button {
                showsConnection = true
            } label: {
                Label("AI をつないで下準備も頼む", systemImage: "link")
                    .frame(minHeight: 44)
            }
            .accessibilityIdentifier("onboarding-agent-connect")
        }
        .buttonStyle(.borderless)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .card()
        .sheet(item: $intake.presented) { IntakeSheet(source: $0) }
        .sheet(isPresented: $showsConnection) {
            NavigationStack {
                AgentSettings()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("閉じる") { showsConnection = false }
                        }
                    }
            }
        }
    }
}
