import Foundation
import Testing
@testable import FELSMATA

struct TeamOffersTests {
    private let json = Data("""
    {"tasks":[
      {"id":"00000000-0000-4000-8000-0000000000b1","group_id":"00000000-0000-4000-8000-0000000000a1","group_name":"研究室",
       "title":"議事録","status":"doing","due_at":null,"fm_task_id":"00000000-0000-4000-8000-0000000000d1"},
      {"id":"00000000-0000-4000-8000-0000000000b2","group_id":"00000000-0000-4000-8000-0000000000a1","group_name":"研究室",
       "title":"発表の資料","status":"todo","due_at":"2026-12-15","fm_task_id":null},
      {"id":"00000000-0000-4000-8000-0000000000b3","group_id":"00000000-0000-4000-8000-0000000000a2","group_name":"ゼミ",
       "title":"文献を読む","status":"todo","due_at":null,"fm_task_id":null},
      {"id":"00000000-0000-4000-8000-0000000000b4","group_id":"00000000-0000-4000-8000-0000000000a2","group_name":"ゼミ",
       "title":"図を作る","status":"todo","due_at":"2026-12-13","fm_task_id":null}
    ]}
    """.utf8)

    @Test func decodesTheServerShapeAndKeepsOnlyUntakenOnesByDueDate() throws {
        let response = try APIClient.decoder.decode(TeamTasksResponse.self, from: json)
        #expect(response.tasks.first?.groupName == "研究室")
        #expect(response.tasks.first?.fmTaskId != nil)
        #expect(TeamOffers.pending(response.tasks).map(\.title) == ["図を作る", "発表の資料", "文献を読む"])
    }

    @Test func dueTextShowsMonthAndDayOnly() {
        #expect(TeamOffers.dueText("2026-12-05") == "12/5")
        #expect(TeamOffers.dueText(nil) == nil)
        #expect(TeamOffers.dueText("bad") == nil)
    }
}
