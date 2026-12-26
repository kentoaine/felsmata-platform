import Accelerate
import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct MemoryRankingTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private struct TestEmbedder: TextEmbedder {
        let model = "test"
        let vector: [Float]?
        func vector(for text: String) -> [Float]? { vector }
    }

    @Test func rankingCombinesMeaningTextAndBoundedFreshness() {
        func record(_ id: Int64, _ text: String, daysAgo: Double, vector: [Float]) -> MemoryRecord {
            MemoryRecord(id: id, at: now.addingTimeInterval(-daysAgo * 86_400), body: text,
                         model: "test", vector: Vectors.data(vector))
        }
        let records = [
            record(1, "陶芸実習には手袋を持参する", daysAgo: 365, vector: [0, 1]),
            record(2, "陶芸実習には粘土を持参する", daysAgo: 1, vector: [0, 1]),
            record(3, "ろくろは窓際で使う", daysAgo: 0, vector: [1, 0]),
            record(4, "夕方は図書館に寄る", daysAgo: 0, vector: [0, 1]),
            record(5, "陶芸実習には道具を持参する", daysAgo: 365, vector: [1, 0]),
        ]
        let ranked = MemoryIndex.ranked(records, phrases: ["陶芸実習"], target: [1, 0], model: "test",
                                        minimumSimilarity: 0.2, now: now)
        #expect(ranked.map(\.id) == [5, 2, 1, 3])
    }

    @Test func lexicalSearchSurvivesMissingVectorsAndModelChangesWithoutRewritingRecords() throws {
        let database = try LocalDatabase(path: nil)
        let index = MemoryIndex(database: database, embedder: BigramEmbedder())
        let body = "ＳＱＬ演習は図書室で進める"
        try index.remember([body, "公園の東側で水彩画を描く"], at: now)
        let original = try index.all()
        for vector: [Float]? in [nil, [1, 0]] {
            let other = MemoryIndex(database: database, embedder: TestEmbedder(vector: vector))
            #expect(try other.search("sql 演習", now: now) == [body])
            #expect(try other.all() == original)
        }
        let changed = MemoryIndex(database: database, embedder: TestEmbedder(vector: [1, 0]))
        try changed.reindex()
        #expect(try changed.all().allSatisfy { $0.model == "test" })
        #expect(try index.search("sql 演習", now: now) == [body])
        try index.remember(changes: [.init(before: body, after: "版画実習は講堂で行う")], at: now)
        #expect(try index.search("sql 演習", now: now).isEmpty)
        #expect(try index.search("版画実習", now: now) == ["版画実習は講堂で行う"])
    }

    @Test func collisionsAndSharedEndingsDoNotSelectUnrelatedMemories() throws {
        let embedder = BigramEmbedder()
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: embedder)
        #expect(embedder.vector(for: "紅茶") == embedder.vector(for: "作業"))
        try index.remember(["英語の小テストは金曜に実施する"], changes: [.init(after: "紅茶")], at: now)
        #expect(try index.search("作業", now: now).isEmpty)
        #expect(try index.search("部屋の掃除をする", now: now).isEmpty)
        #expect(try index.search("　", now: now).isEmpty)
        #expect(try index.search("紅茶", limit: 0, now: now).isEmpty)
    }

    @Test func approvedChangesStillReachTheIndexWhenTheModelCannotEmbedTheText() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: TestEmbedder(vector: nil))
        let old = "木工実習は火曜日"
        let new = "木工実習は水曜日"
        try index.remember(changes: [.init(after: old)], at: now)
        #expect(try index.search("木工実習", now: now) == [old])
        for _ in 1...2 { try index.remember(changes: [.init(before: old, after: new)], at: now) }
        #expect(try index.all().map(\.model) == [BigramEmbedder().model])
        #expect(try index.search("木工実習", now: now) == [new])
        try index.remember(changes: [.init(before: new)], at: now)
        #expect(try index.search("木工実習", now: now).isEmpty)
    }

    @Test func failedReplacementLeavesTheOldMatchesUntilTheRetrySucceeds() throws {
        let database = try LocalDatabase(path: nil)
        let index = MemoryIndex(database: database, embedder: TestEmbedder(vector: nil))
        let old = "天体観測には三脚を使う"
        let new = "天体観測には望遠鏡を借りる"
        try index.remember([old], at: now)
        let edit = MemoryIndex.Change(before: old, after: new)
        try database.queue.write { db in
            try db.execute(sql: "CREATE TRIGGER rejectIndex BEFORE INSERT ON memory BEGIN SELECT RAISE(ABORT, 'rejected'); END")
        }
        #expect(throws: DatabaseError.self) { try index.remember(changes: [edit], at: now) }
        #expect(try index.search("天体観測", now: now) == [old])
        try database.queue.write { db in try db.execute(sql: "DROP TRIGGER rejectIndex") }
        try index.remember(changes: [edit], at: now)
        #expect(try index.search("天体観測", now: now) == [new])
    }

    @Test func kindAndTodayTitlesEachFindTheirOwnMemory() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        let morning = "朝の準備は鞄の中身から確認する"
        let evening = "振り返りは一行ずつ日記に書く"
        let event = "合唱の練習には楽譜を持っていく"
        try index.remember([morning, evening, event], at: now)
        #expect(try index.search(CallKind.morning.memoryQuery, now: now) == [morning])
        #expect(try index.search(CallKind.evening.memoryQuery, now: now) == [evening])
        let results = try index.search(CallKind.morning.memoryQuery, topics: ["合唱の練習"], now: now)
        #expect(results == [event, morning])
    }

    @Test func everyTopicCanMatchOnceAndHealthTopicsAndRecordsStayOut() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        let title = "野外写生"
        let expected = "野外写生の道具は前日にそろえる"
        try index.remember([expected, "野外写生と体 調のメモ", "野外写生と薬の記録", "野外写生と病気の記録",
                            "会報編集は月曜日に行う"], at: now)
        let topics = [String(repeating: "演習", count: 160), "会報編集と睡眠", title, title]
        #expect(try index.search(CallKind.morning.memoryQuery, topics: topics, now: now) == [expected])
        #expect(try index.all().count == 5)
    }

    @Test func japaneseRecallAtFiveDoesNotFallBelowCosineOnly() throws {
        let examples: [(question: String, answer: String)] = [
            ("統計学の課題はどの形式で出す？", "統計学の演習は計算過程も含めて紙で提出する"),
            ("英語の発表の持ち時間は？", "英語の授業では発表が五分で質疑が二分ある"),
            ("製図の授業の持ち物は？", "製図には三角定規と方眼紙を持参する"),
            ("地理の小テストの範囲は？", "地理の小テストは前の週に読んだ章から出る"),
            ("古典の予習で最初にやることは？", "古典は声に出して読んでから現代語訳を作る"),
            ("陶芸実習の服装を確認したい", "陶芸の実習では汚れてもよいエプロンを使う"),
            ("数学の講義はどこで復習する？", "数学は講義の直後に図書室で問題を解き直す"),
            ("ゼミの資料を配るタイミングは？", "ゼミ資料は前日の夕方までに共有する"),
            ("観測データの保存先は？", "観測データは月ごとに研究用の共有フォルダに置く"),
            ("論文の引用はどう管理している？", "引用した論文は書誌カードにページ番号も控える"),
            ("実験ノートの書き方は？", "実験ノートには日付と条件を最初に記入する"),
            ("顕微鏡を使う前に何が必要？", "顕微鏡は研究室の予約表で空きを確かめる"),
            ("学会ポスターの配色は？", "学会のポスターは紺と白の二色にそろえる"),
            ("標本の整理は何順？", "標本は採集した場所ごとに分けて番号順に並べる"),
            ("研究会で結果を見せる方法は？", "研究会では数表よりもグラフで変化を示す"),
            ("図書館の返却はいつ？", "借りた本は金曜の帰りに図書館へ返す"),
            ("資源ごみを出す曜日は？", "資源ごみの日は隔週の火曜日"),
            ("自転車の点検はどのくらいの頻度？", "月初めに自転車のタイヤとライトを確認する"),
            ("買い物のメモはどこ？", "買い物リストは冷蔵庫の横に貼っている"),
            ("洗濯物を干す場所は？", "雨の日の洗濯物は室内の物干し台に掛ける"),
            ("宅配便を受け取る時間帯は？", "宅配便は夕方以降の枠を選ぶ"),
            ("合唱の練習に何を持っていく？", "合唱には楽譜と録音用の小さな機器を持参する"),
            ("集中したいときの音楽は？", "集中するときは歌詞のない音楽が好き"),
            ("下書きには何を使うのが好き？", "原稿の下書きは鉛筆で紙に書くのが楽"),
            ("読書するならどんな席？", "読書は窓側の静かな席が落ち着く"),
            ("予定の組み方の好みは？", "午前の予定には移動の余白を多めに取る"),
            ("発表練習は一人でする？", "発表の練習は二人一組で交代するのが好き"),
            ("作業を始めるきっかけは？", "作業の最初に机の上を片付けると取りかかりやすい"),
            ("休みの日に写真を撮るなら？", "休日の写真は公園の花を中心に撮る"),
            ("コーヒーの好みは？", "コーヒーは浅煎りを選ぶことが多い"),
        ]
        let distractors = [
            "英語の小テストは単語帳から出る", "講義の資料は帰宅後に整理する", "研究室の発表は月に一度ある",
            "実験の結果は図表で提出する", "図書館では検索用の端末を使う", "研究会の資料は紙で配る",
            "作業時間を記録するノートを持っている", "買い物の帰りに本屋へ寄る", "陶芸作品は棚に並べて飾る",
            "数学の課題は来週までに提出する", "夕方の予定は手帳に書いておく", "音楽の授業は月曜日にある",
        ]
        let embedder = BigramEmbedder()
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: embedder)
        try index.remember(examples.map(\.answer) + distractors, at: now)
        let records = try index.all().sorted { ($0.id ?? 0) < ($1.id ?? 0) }
        try #require(records.count == examples.count + distractors.count)
        var before = 0, after = 0
        for (question, answer) in examples {
            let target = try #require(embedder.vector(for: question))
            let previous = records.map { (body: $0.body, similarity: vDSP.dot(target, Vectors.floats($0.vector))) }
                .filter { $0.similarity >= 0.2 }
                .sorted { $0.similarity > $1.similarity }
                .prefix(5)
            if previous.contains(where: { $0.body == answer }) { before += 1 }
            if try index.search(question, limit: 5, now: now).contains(answer) { after += 1 }
        }
        #expect(before == 15)
        #expect(after >= before)
        #expect(after >= 25)
    }
}
