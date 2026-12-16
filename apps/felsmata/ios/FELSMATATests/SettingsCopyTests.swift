import Foundation
import Testing
@testable import FELSMATA

struct SettingsCopyTests {
    private static let banned = ["診断", "治療", "治る", "治す", "改善します", "効果", "予防", "必ず", "防ぎます"]

    @Test func copyAvoidsAssertiveHealthClaims() {
        for text in SettingsCopy.all + [AgentPrompts.sharing, AgentPrompts.schedule] {
            for word in Self.banned {
                #expect(!text.contains(word), "禁止語「\(word)」")
            }
        }
    }

    @Test func agentExplainsWhatMuseCanReadAndDeliver() {
        for phrase in ["作業予定とタスク", "Inbox に候補", "MUSE から届き", "アプリには戻りません", "健康の数値や通話の内容は渡しません"] {
            #expect(AgentPrompts.sharing.contains(phrase))
        }
        for phrase in ["毎朝7時・昼12時・夜21時", "get_schedule", "締切", "リサーチ", "開始前にリマインド", "取り消して", "変化がなければ連絡しなくていい"] {
            #expect(AgentPrompts.schedule.contains(phrase))
        }
    }

    @Test func copyStatesWhatIsSentAndNotStored() {
        #expect(SettingsCopy.dataFooter.contains("このiPhoneの中にだけ"))
        #expect(SettingsCopy.dataFooter.contains("サーバーに保存しません"))
        #expect(!SettingsCopy.dataFooter.contains("通話の文字起こしは、このiPhoneの中にだけ"))
        #expect(SettingsCopy.healthFooter.contains("保存しません"))
        #expect(SettingsCopy.healthFooter.contains("実測値はこのiPhoneから送りません"))
        #expect(SettingsCopy.healthUsage.contains("睡眠の時刻や長さ"))
        #expect(SettingsCopy.healthUsage.contains("休息の提案"))
        #expect(SettingsCopy.healthFooter.contains("選んだチームにだけ"))
    }

    @Test func usageDescriptionMatchesInfoPlist() {
        guard let plist = Bundle.main.object(forInfoDictionaryKey: "NSHealthShareUsageDescription") as? String else { return }
        #expect(plist == SettingsCopy.healthUsage)
    }

    @Test func aiExplainsDestinationsAndScope() {
        #expect(SettingsCopy.elevenLabs.contains("通話の音声"))
        #expect(SettingsCopy.openAI.contains("タスクの題名"))
        #expect(SettingsCopy.anthropic.contains("文字起こし"))
        #expect(SettingsCopy.anthropic.contains("承認済み"))
        #expect(SettingsCopy.typeSafe.contains("区分"))
        #expect(SettingsCopy.aiChoice.contains("取り消せます"))
        #expect(SettingsCopy.aiPrivacy.contains("承認した記憶"))
        for word in ["位置", "場所の名前", "健康の実測値", "予定のタイトル"] {
            #expect(SettingsCopy.aiPrivacy.contains(word))
        }
        let mic = Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") as? String
        #expect(mic?.contains("ElevenLabs") == true)
    }

    @MainActor @Test func introductionDoesNotGrantConsentAndRevocationSurvivesReload() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let profile = try #require(store.profile)
        #expect(profile.needsAIIntroduction)
        store.startCall()
        #expect(store.showsAIIntroduction)
        #expect(store.activeCall == nil)
        profile.markAIIntroductionSeen()
        #expect(!profile.needsAIIntroduction)
        #expect(!profile.allowsAdditionalAI)
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        #expect(store.profile?.allowsAdditionalAI == true)
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: false)))
        await store.load()
        #expect(store.profile?.aiConsentVersion == nil)
        #expect(store.profile?.aiConsentAt == nil)
        #expect(store.profile?.needsAIIntroduction == false)
    }
}
