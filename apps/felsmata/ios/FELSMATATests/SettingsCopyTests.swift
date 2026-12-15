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
        #expect(SettingsCopy.healthFooter.contains("選んだチームにだけ"))
    }

    @Test func usageDescriptionMatchesInfoPlist() {
        guard let plist = Bundle.main.object(forInfoDictionaryKey: "NSHealthShareUsageDescription") as? String else { return }
        #expect(plist == SettingsCopy.healthUsage)
    }
}
