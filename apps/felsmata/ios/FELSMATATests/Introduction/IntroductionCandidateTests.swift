import Foundation
import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct IntroductionCandidateTests {
    private static func item(_ text: String, project: String? = nil, due: String? = nil,
                             answer: Introduction.Item.Answer = .pending, candidate: Bool = true) -> Introduction.Item {
        .init(id: UUID(), text: text, basis: .userSaid, evidence: nil, dueOn: due, answer: answer, masked: false,
              createdTask: candidate ? UUID() : nil, project: project)
    }

    private static func session(_ turns: [Introduction.Turn], phase: Introduction.Phase = .review) -> Introduction {
        Introduction(id: UUID(), phase: phase, expiresAt: .distantFuture, client: .codex, sourceLabel: "Codex", speechEnabled: false, turns: turns)
    }

    @Test func tasksStayCandidatesAndCanOnlyBeDropped() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = store.introduction
        await talk.connect(.codex)
        await fixture.server.answer(.role, ["研究をしている"])
        await talk.refresh()
        #expect(store.inbox.isEmpty)
        await fixture.server.answer(.tasks, ["図の配色をそろえる", "字幕を入れる"], then: .review)
        await talk.refresh()
        #expect(talk.unanswered == 1 && talk.candidates.count == 2 && !talk.settled)
        #expect(!store.inbox.isEmpty)

        talk.answer(talk.introduction?.items ?? [], accept: true)
        await talk.waitForChoices()
        #expect(await fixture.server.bodies("PATCH").count == 1)
        #expect(try store.memory.facts().map(\.body) == ["研究をしている"])
        #expect(talk.introduction?.phase == .review && talk.settled)

        let dropped = try #require(talk.candidates.first)
        talk.answer([dropped], accept: false)
        #expect(talk.candidates.count == 1 && !talk.settled)
        await talk.waitForChoices()
        #expect(await fixture.server.bodies("PATCH").last?.contains(#""accept":false"#) == true)
        #expect(talk.candidates.map(\.text) == ["字幕を入れる"] && talk.settled)
    }

    @Test func followUpsComeAfterTheQuestionsAndTheListComesLast() {
        let tasks = [Self.item("図の配色をそろえる"), Self.item("字幕を入れる")]
        let turns: [Introduction.Turn] = [
            .init(question: .tasks, ask: "やることは？", state: .answered, items: tasks,
                  followUps: [.init(ask: "締切は分かる？", state: .answered), .init(ask: "ほかには？", state: .asked)]),
            .init(question: .tools, ask: "道具は？", state: .answered, items: []),
        ]
        let talking = Self.session(turns, phase: .talking).lines.map(\.id)
        #expect(talking == ["tasks", "tasks-answers", "tools", "tools-answers", "tasks-follow-1", "tasks-follow-2"])
        let ended = Self.session(turns).lines
        #expect(ended.map(\.id) == talking + ["tasks-list"])
        #expect(ended.last?.content == .tasks(tasks))
        #expect(ended.compactMap(\.speech) == [.question(.tasks), .question(.tools)])
    }

    @Test func onlyTheFirstOfManyAnswersIsReadAloud() {
        let facts = (1...12).map { Self.item("道具\($0)", candidate: false) }
        let lines = Self.session([.init(question: .tools, ask: "道具は？", state: .answered, items: facts)]).lines
        #expect(lines.compactMap(\.speech) == [.question(.tools), .item(facts[0].id, text: "道具1")])
    }

    @Test func groupsByProjectInTheOrderTheyAppear() {
        let items = [Self.item("1", project: "共同研究"), Self.item("2"), Self.item("3", project: "授業"),
                     Self.item("4", project: " 共同研究 "), Self.item("5", project: "")]
        let groups = ProjectGroup.grouped(items, by: \.project)
        #expect(groups.map(\.project) == ["共同研究", "授業", nil])
        #expect(groups.map { $0.items.map(\.text) } == [["1", "4"], ["3"], ["2", "5"]])
    }

    @Test func theListShowsProjectsAndUnknownDeadlinesWithoutAnAcceptButton() throws {
        let items = [Self.item("図の配色をそろえる", project: "共同研究", due: "2027-01-09"), Self.item("字幕を入れる"),
                     Self.item("部屋を予約する", answer: .exists, candidate: false)]
        let line = TalkLine(question: .tasks, content: .tasks(items))
        var dropped: [UUID] = []
        let (window, host) = try mounted(TalkBubble(line: line, kind: .codex, source: "Codex", speaking: false, choices: [:], canAnswer: true) { item, accept in
            #expect(!accept)
            dropped.append(item.id)
        })
        defer { window.isHidden = true }
        let elements = descendantAccessibilityElements(in: host.view)
        let labels = elements.compactMap(\.accessibilityLabel)
        #expect(labels.contains("共同研究") && labels.contains("そのほか"))
        #expect(labels.contains { $0.contains("字幕を入れる") && $0.contains("締切は分かっていません") })
        #expect(labels.contains("もうある"))
        #expect(!labels.contains { $0.hasPrefix("反映する") })
        let drop = try #require(elements.first { $0.accessibilityLabel == "見送る、図の配色をそろえる" })
        #expect(drop.accessibilityActivate())
        #expect(dropped == [items[0].id])
    }

    @Test func answersOtherThanTasksStayFoldedUnderTheirCount() async throws {
        let items = [Self.item("研究をしている", candidate: false), Self.item("授業を手伝っている", candidate: false)]
        let line = TalkLine(question: .role, content: .answers(items))
        func bubble(_ choices: [UUID: Bool]) -> TalkBubble {
            TalkBubble(line: line, kind: .codex, source: "Codex", speaking: false, choices: choices, canAnswer: true) { _, _ in }
        }
        let (window, host) = try mounted(bubble([:]))
        defer { window.isHidden = true }
        func elements() -> [NSObject] { descendantAccessibilityElements(in: host.view) }
        let count = try #require(elements().first { $0.accessibilityLabel == "ふだんのこと、2件" })
        #expect(count.accessibilityValue == "閉じています")
        #expect(!elements().contains { $0.accessibilityLabel?.contains("研究をしている") == true })
        #expect(count.accessibilityActivate())
        try await waitUntil { elements().contains { $0.accessibilityLabel == "反映する、授業を手伝っている" } }
        #expect(elements().first { $0.accessibilityLabel == "ふだんのこと、2件" }?.accessibilityValue == "開いています")

        let chosen = try mounted(bubble([items[0].id: true, items[1].id: false]))
        defer { chosen.0.isHidden = true }
        #expect(descendantAccessibilityElements(in: chosen.1.view).contains { $0.accessibilityLabel == "ふだんのこと、2件、選択済み" })
    }

    @Test(arguments: [Introduction.Turn.State.asked, .answered])
    func aFollowUpShowsWhetherItsAnswerArrived(state: Introduction.Turn.State) throws {
        let line = TalkLine(question: .projects, content: .followUp(1, .init(ask: "いつまで？", state: state)))
        let (window, host) = try mounted(TalkBubble(line: line, kind: .codex, source: "Codex", speaking: false, choices: [:], canAnswer: true) { _, _ in })
        defer { window.isHidden = true }
        let label = try #require(descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel).first { $0.contains("いつまで？") })
        #expect(label.contains("答えが届きました") == (state == .answered))
    }

    @Test func tasksOverTheLimitAreSetApartFromTheOnesTheCallCovers() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = store.introduction
        await talk.connect(.codex)
        await fixture.server.answer(.tasks, ["図の配色をそろえる", "資料を印刷する", "字幕を入れる", "写真を選ぶ"], then: .review, candidates: 2)
        await talk.refresh()
        let introduction = try #require(talk.introduction)
        let (window, host) = try mounted(TalkView(talk: talk, introduction: introduction, shown: introduction.lines.count, active: true,
                                                  api: store.api) { _ in })
        defer { window.isHidden = true }
        func labels() -> [String] { descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel) }
        try await waitUntil { labels().contains("通話で確かめる　2") }
        #expect(labels().filter { $0.hasPrefix("見送る、") } == ["見送る、図の配色をそろえる", "見送る、資料を印刷する"])
        let heading = try #require(labels().firstIndex(of: "候補に入らなかった　2"))
        #expect(labels()[heading...].dropFirst().prefix(2) == ["字幕を入れる", "写真を選ぶ"])
    }

    @Test func whenNothingBecameACandidateTheListSaysSoAndNoCallIsOffered() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = store.introduction
        await talk.connect(.codex)
        await fixture.server.answer(.tasks, ["字幕を入れる"], then: .review, candidates: 0)
        await talk.refresh()
        let introduction = try #require(talk.introduction)
        let (window, host) = try mounted(TalkView(talk: talk, introduction: introduction, shown: introduction.lines.count, active: true,
                                                  api: store.api) { _ in })
        defer { window.isHidden = true }
        func labels() -> [String] { descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel) }
        try await waitUntil { labels().contains("完了") }
        #expect(labels().contains("候補に入らなかった　1"))
        #expect(!labels().contains { $0.contains("通話で確かめる") || $0.hasPrefix("見送る、") })
    }

    @Test func theCallTakesTheRestOfTheBackgroundAlongAndWaitsWhenItCannot() async throws {
        let fixture = try TalkFixture()
        let store = fixture.store()
        let talk = store.introduction
        await talk.connect(.codex)
        await fixture.server.answer(.role, ["研究をしている", "授業を手伝っている", "以前の担当"])
        await fixture.server.answer(.tasks, ["図の配色をそろえる", "字幕を入れる"], then: .review)
        await talk.refresh()
        let introduction = try #require(talk.introduction)
        talk.answer([try #require(introduction.pending.last)], accept: false)
        await talk.waitForChoices()
        var finishes: [Bool] = []
        let (window, host) = try mounted(TalkView(talk: talk, introduction: introduction, shown: introduction.lines.count, active: true,
                                                  api: store.api) { finishes.append($0) })
        defer { window.isHidden = true }
        func button(_ label: String) -> NSObject? {
            descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        let title = "反映して、通話で確かめる　2"
        try await waitUntil { button(title) != nil }
        #expect(button("残りをぜんぶ反映　2") != nil && button("完了") == nil)
        await fixture.server.refuse("PATCH", with: 503)
        #expect(button(title)?.accessibilityActivate() == true)
        try await waitUntil { talk.trouble == .interrupted }
        #expect(finishes.isEmpty && talk.unanswered == 2)

        await fixture.server.refuse("PATCH", with: nil)
        try await waitUntil { button(title)?.accessibilityTraits.contains(.notEnabled) == false }
        #expect(button(title)?.accessibilityActivate() == true)
        try await waitUntil { finishes == [true] }
        #expect(try store.memory.facts().map(\.body).sorted() == ["授業を手伝っている", "研究をしている"].sorted())
        #expect(button("通話で確かめる　2") != nil)
    }

    @Test func confirmationsStartTheSameCallAndKeepTheirOwnApproval() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let profile = try #require(store.profile)
        profile.markAIIntroductionSeen()
        store.inbox = [InboxItem(id: UUID(), title: "図の配色をそろえる", symbol: "sparkles", project: "共同研究")]
        let view = NavigationStack { ConfirmationsView() }.environment(store).environment(\.scenePhase, .active)
        let (window, host) = try mounted(view, height: 1600)
        defer { window.isHidden = true }
        func elements() -> [NSObject] { descendantAccessibilityElements(in: host.view) }
        try await waitUntil { elements().contains { $0.accessibilityLabel == "通話で確かめる　1" } }
        #expect(elements().contains { $0.accessibilityLabel == "追加" } && elements().contains { $0.accessibilityLabel == "共同研究" })
        let call = try #require(elements().first { $0.accessibilityLabel == "通話で確かめる　1" })
        #expect(call.accessibilityActivate())
        #expect(store.activeCall?.kind == .intake)
    }

    @Test func theCallFromTheConfirmationsAlsoTakesTheBackgroundAlong() async throws {
        let fixture = try TalkFixture()
        var sources = DeviceSources.live
        sources.requestMicrophone = { false }
        let store = fixture.store(sources: sources)
        let talk = store.introduction
        await talk.connect(.codex)
        await fixture.server.answer(.role, ["研究をしている"])
        await fixture.server.answer(.tasks, ["図の配色をそろえる"], then: .review)
        await talk.refresh()
        store.inbox = [InboxItem(id: UUID(), title: "図の配色をそろえる", symbol: "sparkles", project: nil)]
        let view = NavigationStack { ConfirmationsView() }.environment(store).environment(\.scenePhase, .active)
        let (window, host) = try mounted(view, height: 1600)
        defer { window.isHidden = true }
        func button() -> NSObject? {
            descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == "反映して、通話で確かめる　1" }
        }
        try await waitUntil { button() != nil }
        await fixture.server.refuse("PATCH", with: 503)
        #expect(button()?.accessibilityActivate() == true)
        try await waitUntil { descendantAccessibilityElements(in: host.view).contains { $0.accessibilityLabel == "通信が途切れました。" } }
        #expect(store.activeCall == nil && talk.unanswered == 1)

        await fixture.server.refuse("PATCH", with: nil)
        try await waitUntil { button()?.accessibilityTraits.contains(.notEnabled) == false }
        #expect(button()?.accessibilityActivate() == true)
        try await waitUntil { store.activeCall?.kind == .intake }
        #expect(try store.memory.facts().map(\.body) == ["研究をしている"])
        try await waitUntil { talk.introduction == nil }
    }

    @Test func theFirstIntakeCallExplainsTheAIAndThenResumes() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let profile = try #require(store.profile)
        store.startCall(.intake)
        #expect(store.showsAIIntroduction && store.activeCall == nil)
        #expect(store.callAfterAIIntroduction == .intake)
        profile.markAIIntroductionSeen()
        store.startCall(try #require(store.callAfterAIIntroduction))
        #expect(store.activeCall?.kind == .intake)
    }
}
