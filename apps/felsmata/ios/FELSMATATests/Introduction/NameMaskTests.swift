import Testing
@testable import FELSMATA

struct NameMaskTests {
    @Test(arguments: [
        ("田中太郎さんとの共同研究の論文を書く", "＊＊＊さんとの共同研究の論文を書く"),
        ("上司の鈴木に週報を送る", "上司の＊＊＊に週報を送る"),
        ("佐藤先生のゼミの資料を作る", "＊＊＊先生のゼミの資料を作る"),
        ("森教授に相談する", "＊＊＊教授に相談する"),
        ("石川さんの案件を進める", "＊＊＊さんの案件を進める"),
        ("スミスさんに返信する", "＊＊＊さんに返信する"),
        ("John Smith と打ち合わせ", "＊＊＊ と打ち合わせ"),
        ("090-0000-0000 に電話する", "＊＊＊ に電話する"),
    ])
    func hidesPeopleAndContacts(text: String, expected: String) {
        #expect(NameMask().masked(text) == expected)
    }

    @Test(arguments: [
        "共同研究者とデータを整理する", "石川県の案件を進める", "森の写真を整理する", "お客さん向けの資料を作る",
        "担当の先生に提出する", "営業部長に報告する", "Adobe Premiere Pro と Claude Code をよく使う", "朝は文章が進みやすい", "一人で静かに進めたい",
    ])
    func leavesRolesPlacesAndToolsAsTheyAre(text: String) {
        #expect(NameMask().masked(text) == text)
    }

    @Test func hidesTheNameThisPersonGave() {
        #expect(NameMask(ownNames: ["ナギ"]).masked("ナギの原稿を直す") == "＊＊＊の原稿を直す")
        #expect(NameMask(ownNames: ["", "け"]).masked("けさの作業") == "けさの作業")
    }

    @Test(arguments: ["田中さんと佐藤さんの図を、鈴木に送る", "＊＊＊の田中さんに聞く", "山田花子の原稿と https://example.com/a を見る"])
    func sendsOnlyTheServerTextWithPartsReplaced(text: String) {
        let masked = NameMask().masked(text)
        #expect(masked != text)
        #expect(TalkServer.accepts(masked, for: text))
        #expect(NameMask().masked(masked) == masked)
    }
}
