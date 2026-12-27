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
}
