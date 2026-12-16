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
        #expect(SettingsCopy.elevenLabs.contains("今日の予定の名前"))
        #expect(SettingsCopy.openAI.contains("タスクの題名"))
        #expect(SettingsCopy.anthropic.contains("文字起こし"))
        #expect(SettingsCopy.anthropic.contains("承認済み"))
        #expect(SettingsCopy.all.contains(SettingsCopy.sarashina))
        for phrase in ["国内の SB Intuitions", "Sarashina", "通話で承認した記憶の本文", "予定・タスクの名前",
                       "住所", "電話番号", "メールアドレス", "カード番号", "体調の話を含む文は送りません"] {
            #expect(SettingsCopy.sarashina.contains(phrase))
        }
        for phrase in ["通話を始めるときだけ", "今日の予定の名前", "ElevenLabs", "Sarashina"] {
            #expect(SettingsCopy.calendarSharing.contains(phrase))
        }
        for phrase in ["曜日の区分", "起床の目安との前後", "場所の区分", "次の予定まで", "応答の実績", "出られなかった理由の区分", "電話・通知・見送り"] {
            #expect(SettingsCopy.typeSafe.contains(phrase))
        }
        #expect(SettingsCopy.aiChoice.contains("取り消せます"))
        #expect(!SettingsCopy.placeSharing.contains("今後は"))
        #expect(SettingsCopy.aiChoice.contains("カレンダーから予定の名前を送らずに"))
        #expect(SettingsCopy.aiPrivacy.contains("曜日ごとのふだんの起床の目安（15分単位）"))
        #expect(SettingsCopy.healthFooter.contains(SettingsCopy.wakeSharing))
        #expect(SettingsCopy.aiPrivacy.contains("承認した記憶"))
        for word in ["同意", "計画と通話", "予定の名前", "場所の区分（自宅・学校や職場・外のどれか）",
                     "この同期では位置の座標や場所の名前は送りません", "健康の実測値は送りません", "通話で話した場所の名前や予定のタイトル"] {
            #expect(SettingsCopy.aiPrivacy.contains(word))
        }
        let calendar = Bundle.main.object(forInfoDictionaryKey: "NSCalendarsFullAccessUsageDescription") as? String
        #expect(calendar?.contains(SettingsCopy.calendarSharing) == true)
        for key in ["NSLocationWhenInUseUsageDescription", "NSLocationAlwaysAndWhenInUseUsageDescription"] {
            let usage = Bundle.main.object(forInfoDictionaryKey: key) as? String
            #expect(usage?.contains(SettingsCopy.placeSharing) == true)
        }
        let mic = Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") as? String
        #expect(mic?.contains("ElevenLabs") == true)
    }

    @MainActor @Test func previousConsentAndIntroductionDoNotCoverTheNewScope() async throws {
        let store = try #require(SampleData.store())
        let me: MeResponse = try await store.api.get("/v1/me")
        var profile = me.profile
        profile.aiConsentVersion = "ai-v1"
        profile.aiConsentAt = Timestamp.format(.now)
        let previous = "aiIntroduction.ai-v1.\(profile.userId.uuidString)"
        UserDefaults.standard.set(true, forKey: previous)
        defer { UserDefaults.standard.removeObject(forKey: previous) }
        store.profile = profile
        #expect(!profile.allowsAdditionalAI)
        #expect(profile.needsAIIntroduction)
        store.startCall()
        #expect(store.showsAIIntroduction)
        #expect(store.activeCall == nil)
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        #expect(store.profile?.aiConsentVersion == "ai-v2")
        #expect(store.profile?.allowsAdditionalAI == true)
        #expect(store.profile?.needsAIIntroduction == false)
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
