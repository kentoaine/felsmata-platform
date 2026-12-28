import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct CallTaskDecisionTests {
    private let callID = UUID()
    private let task = UUID()

    private func rows(_ details: [(group: String, detail: String)]) throws -> [CallItemDTO] {
        let items = details.map {
            #"{"id":"\#(UUID())","call_id":"\#(callID)","item_group":"\#($0.group)","title":"有機化学レポート","detail":\#($0.detail)}"#
        }
        return try APIClient.decoder.decode([CallItemDTO].self, from: Data("[\(items.joined(separator: ","))]".utf8))
    }

    private func item(_ detail: String, group: String = "plan") throws -> ReviewItem? {
        try rows([(group, detail)]).first.flatMap { ReviewItem($0, calendar: Timestamp.planCalendar) }
    }

    @Test func agreedAndUnsureStartsGoToSeparateSectionsAndOnlyTheAgreedOneStartsOn() throws {
        let agreed = try #require(try item(#"{"taskId":"\#(task)","startAt":"2026-12-28T01:00:00.000Z","dueAt":null}"#))
        let unsure = try #require(try item(#"{"taskId":"\#(task)","startAt":"2026-12-28T01:00:00.000Z","dueAt":null,"needsConfirmation":true}"#))
        #expect(agreed.section == .start && agreed.on)
        #expect(unsure.section == .unsure && !unsure.on)
        #expect(agreed.note == "▶ 12/28 10:00" && unsure.note == agreed.note)
        #expect(ReviewSelection([agreed, unsure]).ids == [agreed.id])
    }

    @Test func anAdoptedCandidateCarriesItsDeadlineProjectAndFirstStep() throws {
        let adopted = try #require(try item("""
        {"intake":"adopt","taskId":"\(task)","taskTitle":"有機化学レポート","dueAt":"2027-01-08T23:59:00+09:00","startAt":null,
         "project":"夏の実習","outline":{"done":null,"steps":["見出しを3つ書く"]}}
        """))
        let decision = try #require(adopted.decision)
        #expect(adopted.section == .adopt && adopted.on && adopted.note.isEmpty)
        #expect(decision.dueAt == Timestamp.parse("2027-01-08T23:59:00+09:00"))
        #expect(decision.project == "夏の実習" && decision.steps == ["見出しを3つ書く"] && decision.done == nil)
        let requested = try #require(try item(#"{"intake":"adopt","taskId":"\#(task)","needsConfirmation":true}"#))
        #expect(requested.section == .unsure && !requested.on && requested.decision?.intake == .adopt)
    }

    @Test func aDroppedCandidateIsSelectedButNeverAcceptedFromTheWatch() async throws {
        let store = try #require(SampleData.store())
        let call = CallDTO(id: callID, kind: "intake", startedAt: .now, endedAt: .now, summary: "")
        let dropped = try rows([("plan", #"{"intake":"drop","taskId":"\#(task)","dueAt":null,"startAt":null}"#)])
        let session = CallSession(reviewing: PendingReview(call: call, items: dropped), store: store)
        #expect(session.items.map(\.section) == [.drop])
        #expect(ReviewSelection(session.items).ids == dropped.map(\.id))
        #expect(session.requiresPhoneReview)
        #expect(!(await session.apply(fromWatch: true)))
    }

    @Test func stepsForAnOpenTaskAndForANewTaskAreKeptApartFromDeadlines() throws {
        let steps = try #require(try item("""
        {"taskId":"\(task)","startAt":null,"dueAt":null,"outline":{"done":"先生に通しで見せられる","steps":["見出しを書き出す","図を集める"]}}
        """))
        #expect(steps.section == .outline && steps.on)
        #expect(steps.decision?.done == "先生に通しで見せられる" && steps.decision?.steps.count == 2)
        let deadline = try #require(try item(#"{"taskId":"\#(task)","dueAt":"2027-01-08T23:59:00+09:00"}"#))
        #expect(deadline.section == .plan && deadline.decision == nil && deadline.note == "締切 1/8 23:59")
        let added = try #require(try item(#"{"project":"秋の展示","outline":{"done":null,"steps":["写真を選ぶ"]}}"#, group: "task"))
        #expect(added.section == .task && added.decision?.project == "秋の展示" && added.decision?.intake == nil)
    }

    @Test func onlyTheKeySaysThatThereIsNoDeadline() throws {
        let key = #""dueAt":null,"noDeadline":true"#
        let open = try #require(try item(#"{"taskId":"\#(task)",\#(key)}"#))
        #expect(open.section == .plan && open.on && open.note == "締切なし")
        let adopted = try #require(try item(#"{"intake":"adopt","taskId":"\#(task)",\#(key)}"#))
        #expect(adopted.section == .adopt && adopted.note.isEmpty && adopted.decision?.noDeadline == true)
        let named = #"[{"id":"\#(UUID())","call_id":"\#(callID)","item_group":"plan","title":"掲示の見直し（締切なし）","detail":{"intake":"adopt","taskId":"\#(task)"}}]"#
        let row = try #require(try APIClient.decoder.decode([CallItemDTO].self, from: Data(named.utf8)).first)
        #expect(ReviewItem(row, calendar: Timestamp.planCalendar)?.decision?.noDeadline == false)
    }

    @Test(arguments: [
        ("plan", #"{"intake":"drop"}"#), ("task", #"{"intake":"adopt","taskId":"0f519a02-efaf-4c0e-be11-5fd1e894b178"}"#),
        ("memory", #"{"outline":{"done":null,"steps":["写真を選ぶ"]}}"#), ("plan", #"{"outline":{"done":null,"steps":["写真を選ぶ"]}}"#),
        ("plan", #"{"intake":"drop","taskId":"0f519a02-efaf-4c0e-be11-5fd1e894b178","startAt":"2026-12-28T01:00:00Z","restMinutes":20}"#),
    ])
    func aDecisionWithoutItsTaskOrMixedWithAnotherKindIsNotShown(group: String, detail: String) throws {
        #expect(try item(detail, group: group) == nil)
    }

    @Test func anUnspokenDeadlineComesFromTheCandidateAndASpokenOneReplacesIt() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan, demo: .decisions))
        await store.load()
        let candidate = try #require(store.inbox.first)
        let saved = try #require(candidate.dueAt)
        func adoption(_ detail: CallItemDetail) throws -> CallAdoption {
            store.adoption(try #require(CallTaskDecision(detail)))
        }
        #expect(try adoption(.init(taskId: candidate.id, intake: .adopt)).deadline == .on(saved))
        let spoken = "2027-01-08T14:59:00Z"
        #expect(try adoption(.init(dueAt: spoken, taskId: candidate.id, intake: .adopt)).deadline == Timestamp.parse(spoken).map { .on($0) })
        #expect(try adoption(.init(taskId: UUID(), intake: .adopt)).deadline == nil)
        #expect(try adoption(.init(taskId: candidate.id, intake: .adopt, noDeadline: true)).deadline == .absent)
        store.inbox = [InboxItem(id: candidate.id, title: candidate.title, symbol: "tray", project: "共同研究")]
        let unknown = try adoption(.init(taskId: candidate.id, intake: .adopt))
        #expect(unknown == CallAdoption(deadline: .undecided, project: "共同研究"))
        #expect(try adoption(.init(taskId: candidate.id, intake: .adopt, project: "夏の実習")).project == "夏の実習")
    }

    @Test func theReviewNamesEachDecision() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan, demo: .decisions))
        await store.load()
        SampleCalls.decisions.present(in: store)
        let session = try #require(store.activeCall)
        let dropped = try #require(session.items.first { $0.section == .drop })
        let view = CallReviewChoices(session: session).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 1100)
        defer { window.isHidden = true }
        let labels = descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        for title in ["確かめたい項目", "決めた時刻", "タスクにする", "候補から外す", "手順"] { #expect(labels.contains(title)) }
        let spoken = labels.joined(separator: "\n")
        for text in ["候補から外す、\(dropped.title)", "締切、", "プロジェクト、夏の実習", "最初の一歩、見出しを3つ書く", "手順2、表を写す", "締切なし"] {
            #expect(spoken.contains(text))
        }
    }

    @Test(arguments: [true, false])
    func theTaskListIsReadAgainAfterDeciding(accept: Bool) async throws {
        let store = try #require(SampleData.store(scene: .firstPlan, demo: .decisions))
        await store.load()
        SampleCalls.decisions.present(in: store)
        let session = try #require(store.activeCall)
        let adopted = try #require(session.items.first { $0.section == .adopt }?.decision?.taskID)
        let dropped = try #require(session.items.first { $0.section == .drop }?.decision?.taskID)
        #expect(Set(store.inbox.map(\.id)).isSuperset(of: [adopted, dropped]))
        if accept { #expect(await session.apply()) } else { await session.skipAll() }
        #expect((store.task(adopted) != nil) == accept)
        #expect(store.task(dropped) == nil)
        #expect(Set(store.inbox.map(\.id)).isDisjoint(with: [adopted, dropped]) == accept)
        #expect(store.pendingReviews.isEmpty)
    }
}
