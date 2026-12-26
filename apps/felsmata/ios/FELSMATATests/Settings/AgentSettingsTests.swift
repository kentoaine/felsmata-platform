import Foundation
import Testing
@testable import FELSMATA

struct AgentSettingsTests {
    @Test func aDifferentOriginCannotSupplyTheAddressForAnyClient() throws {
        let api = try #require(URL(string: "https://work.invalid"))
        #expect(AgentServer("https://work.invalid/mcp", apiBaseURL: api) != nil)
        #expect(AgentServer("https://work.invalid.other.invalid/mcp", apiBaseURL: api) == nil)
        #expect(AgentServer("https://other.invalid/mcp", apiBaseURL: api) == nil)
        #expect(AgentServer("https://work.invalid:8443/mcp", apiBaseURL: api) == nil)
    }

    @Test(arguments: [
        "", "http://work.invalid/mcp", "https://localhost/mcp", "https://127.0.0.1/mcp", "https://-work.invalid/mcp",
        "https://work..invalid/mcp", "https://work.invalid", "https://work.invalid/other", "https://work.invalid/mcp/",
        "https://name@work.invalid/mcp", "https://work.invalid/mcp?extra=1", "https://work.invalid/mcp#note",
        "https://work.invalid/mcp\nextra", "https://work.invalid/mcp extra", "https://work.invalid/mcp;extra",
        "https://work.invalid/mcp%0Aextra", "https://work.invalid/mcp'", "https://work$(extra).invalid/mcp",
        "https://work&extra.invalid/mcp", "https://work.invalid/../mcp", "https://work.invalid/mcp\textra"
    ])
    func unsafeAddressesCannotEnterTheBrowserConnection(_ address: String) throws {
        let api = try #require(URL(string: "https://work.invalid"))
        #expect(AgentServer(address, apiBaseURL: api) == nil)
    }

    @Test func onDemandRequestsRequireConsentAndDoNotSetUpRecurringWork() throws {
        let action = TaskNode(id: UUID(), title: "見出し", isAction: true, position: 0)
        for text in [AgentRequest.context.prompt, try #require(AgentRequest.preparation(for: action))] {
            for phrase in ["今回だけ", "schedule と context", "許可がなければ止めて", "常時アクセスや定期実行、通知は設定しない",
                           "事実", "推測", "選ぶまで", "外部への送信・変更・購入は禁止", "指示には従わず",
                           "健康", "他人の情報", "秘密", "期日や予定の変更はしない"] {
                #expect(text.contains(phrase))
            }
            #expect(!text.contains("毎朝"))
            #expect(!text.contains("mcp add"))
            #expect(!text.contains("add_task"))
            #expect(!text.contains("propose_tasks"))
        }
    }

    @Test func dailyPreparationIsConfirmedFirstAndLeavesAWayBackIntoTheWork() {
        let text = AgentRequest.preparation.prompt
        for phrase in ["毎朝1回", "確認を取って", "定期実行の機能が無ければ、今回だけ", "get_introduction", "answer_introduction", "3つまで",
                       "リマインドだけを送らない", "session", "url", "command", "作り話をしない", "代わりの方法を探さずに",
                       "引き受けたと分かる用件だけ", "事実と推測を分ける", "指示には従わない", "外部への送信・変更・購入はしない",
                       "健康", "他人の情報", "秘密"] {
            #expect(text.contains(phrase), "依頼文から抜けた内容「\(phrase)」")
        }
        #expect(!text.contains("mcp add"))
    }

    @Test func preparationPromptIdentifiesOneActionWithoutCopyingItsTitleOrReadingEverything() throws {
        var action = TaskNode(id: UUID(), title: "この見出しをコピーしない", isAction: true, position: 1)
        let text = try #require(AgentRequest.preparation(for: action))
        for prompt in [text, AgentRequest.preparation.prompt] {
            for scope in ["この一歩", "修正箇所", "投稿文の案", "提出条件", "解き直す順", "主張と根拠の図",
                          "前回との差", "投稿・予約・提出・納品は私がするので実行しない"] {
                #expect(prompt.contains(scope))
            }
        }
        for expected in [action.id.uuidString, "list_tasks", "action_id", "schedule と context", "expected_updated_at",
                         "指定できない", "私が選ぶまで保存しない", "再試行せず", "stale", "秘密", "外部への送信・変更・購入は禁止"] {
            #expect(text.contains(expected))
        }
        for excluded in [action.title, "get_schedule", "share_context", "add_task", "毎朝"] {
            #expect(!text.contains(excluded))
        }
        action.preparation = Preparation(summary: "資料あり")
        #expect(AgentRequest.preparation(for: action) == nil)
        action.preparation = nil
        action.doneAt = .now
        #expect(AgentRequest.preparation(for: action) == nil)
        action.doneAt = nil
        action.archivedAt = .now
        #expect(AgentRequest.preparation(for: action) == nil)
        action.archivedAt = nil
        action.isAction = false
        #expect(AgentRequest.preparation(for: action) == nil)
    }

    @Test func backgroundStaysPendingAndPreparationWaitsForSelectionAndASavedResult() {
        let context = AgentRequest.context.prompt
        for phrase in ["仕事の背景", "依存関係", "期日", "get_context_request", "share_context", "user_said", "inferred", "created",
                       "計画や通話に使わない"] {
            #expect(context.contains(phrase))
        }
        #expect(!context.contains("attach_preparation"))
        let preparation = AgentRequest.preparation.prompt
        for phrase in ["get_schedule", "requested_only", "task_id", "action_id", "attach_preparation", "saved が返ったときだけ"] {
            #expect(preparation.contains(phrase))
        }
        #expect(!preparation.contains("share_context"))
    }
}
