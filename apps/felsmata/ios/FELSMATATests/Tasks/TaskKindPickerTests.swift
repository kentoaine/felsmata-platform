import SwiftUI
import Testing
@testable import FELSMATA

struct TaskKindPickerTests {
    private func spec(_ kind: String, phases: [String] = []) -> TaskKindDTO {
        TaskKindDTO(kind: kind, label: kind, unit: "件", defaultQuantity: 1, maxQuantity: 10,
                    phases: phases.enumerated().map { index, name in
                        .init(key: "step_\(index)", name: name, todo: "", skippable: true)
                    })
    }

    @Test func groupsOnlyTheKindsReturnedByTheServer() {
        let study = ["report", "lab_report", "problemset", "coursework", "exam"]
        let research = ["literature", "slides", "rehearsal", "seminar", "progress", "meeting"]
        let media = ["youtube", "reel", "social_post"]
        let other = ["proposal", "admin", "coordination", "new_kind"]
        let kinds = (media + other + study + research).map { spec($0) }
        let sections = TaskKindSection.grouped(kinds)
        #expect(sections.map(\.title) == ["学業・試験", "研究・発表", "動画・SNS", "その他"])
        #expect(sections.map { $0.kinds.map(\.kind) } == [study, research, media, other])
        #expect(TaskKindSection.grouped([]).isEmpty)
        let earlier = TaskKindSection.grouped([spec("reel"), spec("youtube")])
        #expect(earlier.map(\.title) == ["動画・SNS"])
        #expect(earlier.first?.kinds.map(\.kind) == ["reel", "youtube"])
    }

    @Test func examplesShowTheBeginningAndEndWithoutInventingSteps() {
        let phases = ["支給素材を縦画面で確かめる", "縦型でカットを組む", "テロップを入れる", "修正して納品する"]
        #expect(spec("reel", phases: phases).phasePreview == "支給素材を縦画面で確かめる、縦型でカットを組む、修正して納品する")
        #expect(spec("new_kind", phases: [" 準備 ", "", "確認"]).phasePreview == "準備、確認")
        #expect(spec("slides", phases: ["構成を決める"]).phasePreview == "構成を決める")
        #expect(spec("meeting").phasePreview == nil)
    }

    @Test func anOptionalPublishStepIsNotPartOfTheDefaultExample() {
        var social = spec("social_post", phases: ["投稿文を整える", "確認を依頼する", "投稿を予約する"])
        social.phases[0].skippable = false
        #expect(social.phasePreview == "投稿文を整える")
    }

    @Test func aTableWithoutPhasesKeepsUnknownLabelsAndCodes() throws {
        let json = #"""
        {"kinds":[{"kind":"new_kind","label":"校正","unit":"ページ","default_quantity":1,"max_quantity":5}]}
        """#
        let kinds = try APIClient.decoder.decode(TaskKindsResponse.self, from: Data(json.utf8)).kinds
        let choice = try #require(TaskKindSection.grouped(kinds).first?.kinds.first)
        var draft = TaskAddDraft(title: "原稿の校正")
        draft.selectKind(.fixed(choice.kind))
        #expect(draft.kind.spec(in: kinds)?.label == "校正")
        #expect(choice.phasePreview == nil)
        #expect(draft.input(categoryID: nil).kind == "new_kind")
        #expect(draft.kind.spec(in: []) == nil)
    }

    @Test func changingKindClearsOnlyThePreviousQuantity() {
        var draft = TaskAddDraft(title: "授業課題")
        #expect(draft.input(categoryID: nil).kind == nil)
        draft.selectKind(.fixed("coursework"))
        #expect(draft.input(categoryID: nil).quantity == nil)
        draft.quantityText = "2"
        draft.selectKind(.fixed("coursework"))
        #expect(draft.input(categoryID: nil).quantity == 2)
        draft.selectKind(.fixed("social_post"))
        let post = draft.input(categoryID: nil)
        #expect(post.kind == "social_post" && post.quantity == nil)
        #expect(post.plannedAt == nil && post.dueAt == nil)
        draft.quantityText = "3"
        draft.selectKind(.auto)
        #expect(draft.input(categoryID: nil).kind == "auto" && draft.quantityText.isEmpty)
        draft.selectKind(.none)
        let plain = draft.input(categoryID: nil)
        #expect(plain.kind == nil && plain.quantity == nil && plain.title == "授業課題")
    }
}

@MainActor
extension TaskKindPickerTests {
    @Test(arguments: [TaskAddDraft.Kind.none, .auto, .fixed("seminar")])
    func kindPickerShowsOnlyTheChosenExampleAtLargeTextSizes(selection: TaskAddDraft.Kind) throws {
        let picker = TaskKindPicker(kinds: SampleTasks.kinds.kinds, selection: selection) { _ in }
            .dynamicTypeSize(.accessibility5)
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(picker, height: 740)
        defer { window.isHidden = true }
        let elements = accessibilityElements(in: host.view)
        let menu = try #require(elements.first { $0.accessibilityLabel == "作業の種類" })
        #expect(elements.filter { $0.accessibilityLabel == "作業の種類" }.count == 1)
        #expect(menu.accessibilityFrame.height >= 44)
        #expect(!elements.contains { $0.accessibilityLabel == "進捗報告資料" })
        let examples = elements.compactMap(\.accessibilityLabel).filter { $0.hasPrefix("工程の例") }
        if selection == .fixed("seminar") {
            #expect(menu.accessibilityValue == "ゼミ資料（論文紹介）")
            #expect(examples == ["工程の例、論文と発表の条件を確かめる"])
        } else {
            #expect(menu.accessibilityValue == "おまかせ")
            #expect(examples.isEmpty)
        }
    }
}
