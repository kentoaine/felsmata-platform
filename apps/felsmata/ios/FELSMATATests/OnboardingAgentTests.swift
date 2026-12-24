import Testing
@testable import FELSMATA

@MainActor
struct OnboardingAgentTests {
    @Test func theImportStepCanBeSkippedWithoutChoosingAnAgent() {
        #expect(OnboardingView.Step.tasks.canContinue(lifestyle: nil))
        #expect(!OnboardingView.Step.about.canContinue(lifestyle: nil))
        #expect(OnboardingView.Step.about.canContinue(lifestyle: "その他"))
    }

    @Test func thePasteRequestCanBeUsedWithoutMCPOrChoosingTimes() {
        let text = AgentPrompts.shareContext
        for phrase in ["今回だけ", "背景", "依存関係", "期日", "本人:", "推測:", "日付や時刻を作らない",
                       "外部への送信やツールの実行はしない", "健康", "他人の情報", "秘密"] {
            #expect(text.contains(phrase))
        }
        for command in ["mcp add", "login", "share_context", "attach_preparation", "定期実行"] {
            #expect(!text.contains(command))
        }
    }
}
