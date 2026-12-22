import Foundation

enum TaskCopy {
    static let next = "次にやる1つ"
    static let decomposeFailed = "行動に分けられませんでした"
    static let lastAction = "未完了の行動を1つ残してください"
    static let onboarding = "タスクを行動に分ける"
    static let focus = "「できた」で行動を完了します"
    static let takeBreak = "5分休憩"
    static let finish = "ここまでにする"
    static let continueLater = "続きは後で"
    static let stop = "ここでやめる"
    static let breakEnded = "休憩が終わりました"
    static let timerEnded = "集中の時間が終わりました"
    static let continueAction = "次の行動へ"

    static func resume(minutes: Int) -> String { "\(minutes)分続ける" }
    static func timed(_ title: String, minutes: Int) -> String { "\(title)・\(minutes)分" }
    static func remaining(_ count: Int) -> String { "残り\(count)個" }
    static func agreed(_ count: Int) -> String { "行動\(count)個" }
    static func failedTasks(_ count: Int) -> String {
        "\(count)件のタスクを行動に分けられませんでした。タスク一覧で再試行できます。"
    }
}
