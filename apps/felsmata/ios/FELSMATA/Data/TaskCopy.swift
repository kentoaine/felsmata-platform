import Foundation

enum TaskCopy {
    static let decomposeFailed = "行動に分けられませんでした"
    static let lastAction = "未完了の行動を1つ残してください"
    static let focus = "「できた」で行動を完了します"
    static let takeBreak = "5分休憩"
    static let finish = "ここまでにする"
    static let continueLater = "続きは後で"
    static let stop = "ここでやめる"
    static let breakEnded = "休憩が終わりました"
    static let timerEnded = "集中の時間が終わりました"
    static let continueAction = "次の行動へ"

    static func publicAction(_ value: String, fallback: String) -> String {
        let text = value.precomposedStringWithCompatibilityMapping
            .replacingOccurrences(of: #"[\p{Cf}\p{Cc}\s]"#, with: "", options: .regularExpression)
            .lowercased()
        var draft = ContextIntake.Draft()
        draft.text = value
        guard MemoryIndex.searchable(text), !draft.containsPersonalData,
              !text.contains(/余力|体力|睡眠|回復|痛み|不調|体重|歩数|酸素|憂うつ|メンタル|ストレス|ぐったり|しんど|倦怠|服用|受診|健診|health|heart(rate)?|sleep|spo2/) else {
            return fallback
        }
        return value
    }

    static func resume(minutes: Int) -> String { "\(minutes)分続ける" }
    static func timed(_ title: String, minutes: Int) -> String { "\(title)・\(minutes)分" }
    static func remaining(_ count: Int) -> String { "残り\(count)個" }
    static func agreed(_ count: Int) -> String { "行動\(count)個" }
    static func failedTasks(_ count: Int) -> String {
        "\(count)件のタスクを行動に分けられませんでした。タスク一覧で再試行できます。"
    }
}
