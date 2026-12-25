import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct OnboardingAgentTests {
    @Test func welcomeLeadsToTheAIChoiceAndAQuickFinishWithoutADetour() {
        let choice = OnboardingView.Step.welcome.moved(by: 1)
        #expect(choice == .agent)
        #expect(choice.canContinue(lifestyle: nil))
        #expect(choice.moved(by: 1) == .quickFinish)
        #expect(OnboardingView.Step.quickFinish.moved(by: -1) == .agent)
        #expect(OnboardingView.Step.about.moved(by: -1) == .agent)
        #expect(OnboardingView.Step.tasks.moved(by: 1) == .finish)
        #expect(OnboardingView.Step.finish.moved(by: -1) == .tasks)
    }

    @Test func theShortRouteCannotSaveUnconfirmedChoicesOrConsent() throws {
        let details = ProfilePatch(displayName: "任意", wakeMinutes: 420, ringForCalls: true,
                                   onboarded: true, aiConsent: AIConsent(enabled: true))
        let patch = try #require(OnboardingView.Step.quickFinish.completion(using: details))
        let payload = try JSONDecoder().decode([String: Bool].self, from: APIClient.encoder.encode(patch))
        #expect(payload == ["onboarded": true])
        #expect(OnboardingView.Step.agent.completion(using: details) == nil)
        #expect(OnboardingView.Step.finish.completion(using: details)?.wakeMinutes == 420)
    }

    @Test func aSingleIntroductionOnlyAsksForAuthorizedWorkAndDateOnlyDeadlines() {
        let text = AgentPrompts.introduction
        for phrase in ["今回だけ", "get_introduction", "指定した作業フォルダ", "share_introduction", "最大3件",
                       "推測", "明言した日付だけ", "氏名", "住所", "連絡先", "健康情報", "資料本文", "他人の情報",
                       "確認コードを求めない", "送信や投稿", "通知の設定はしない"] {
            #expect(text.contains(phrase))
        }
        for command in ["mcp add", "mcp login", "add_task", "get_schedule", "list_tasks", "毎朝"] {
            #expect(!text.contains(command))
        }
    }

    @Test func theImportStepCanBeSkippedWithoutChoosingAnAgent() {
        #expect(OnboardingView.Step.tasks.canContinue(lifestyle: nil))
        #expect(!OnboardingView.Step.about.canContinue(lifestyle: nil))
        #expect(OnboardingView.Step.about.canContinue(lifestyle: "その他"))
    }

    @Test func thePasteRequestCanBeUsedWithoutMCPOrChoosingTimes() {
        let text = AgentPrompts.shareContext
        for phrase in ["今回だけ", "背景", "依存関係", "期日", "本人:", "推測:", "日付や時刻を作らない",
                       "外部への送信やツールの実行はしない", "私の氏名", "住所", "メールアドレス", "場所の固有名や座標",
                       "健康", "他人の情報", "秘密"] {
            #expect(text.contains(phrase))
        }
        for command in ["mcp add", "login", "share_context", "attach_preparation", "定期実行"] {
            #expect(!text.contains(command))
        }
    }
}
