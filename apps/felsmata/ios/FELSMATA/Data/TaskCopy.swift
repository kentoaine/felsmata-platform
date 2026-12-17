import Foundation

enum TaskCopy {
    static let next = "次にやる1つ"
    static let decomposeFailed = "行動に分けられませんでした"
    static let oneSentence = "完了の基準を1文で入力してください"
    static let onboarding = "ゴールから、取り組める行動へ"
    static let focus = "「できた」で行動を完了します"
    static let takeBreak = "5分休憩"
    static let finish = "ここまでにする"
    static let resume = "25分続ける"
    static let stop = "ここでやめる"
    static let breakEnded = "休憩が終わりました"
    static let timerEnded = "集中の時間が終わりました"
    static let continueAction = "次の行動へ"
    static let begin = "まずは1つ、始めよう。"
    static let noPlan = "今日は何をしよう？"

    static func remaining(_ count: Int) -> String { "残り\(count)個" }
    static func agreed(_ count: Int) -> String { "行動\(count)個" }
    static func failedTasks(_ count: Int) -> String {
        "\(count)件のタスクを行動に分けられませんでした。タスク一覧から分け直せます。"
    }
}
